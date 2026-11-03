-- 0001_foundation: the docs/03 domain tables and the invariants SQL can hold on its own.
--
-- Runs once, as the migration role, inside one transaction opened by the migration runner.
-- Runtime privileges are granted separately (packages/db/src/access.ts).
--
-- Errors raised by guards use these SQLSTATE codes:
--   F4001 immutable column changed        F4002 append-only row updated or deleted
--   F4003 state transition not allowed    F4004 deferred invariant violated at commit
--   F4005 generation fence violated       F4006 insert precondition not met
--
-- Append-only and immutable tables also refuse TRUNCATE, which skips row-level triggers; a
-- destructive local reset drops the schema instead.
--
-- Amounts are exact integers in unconstrained numeric with a zero-scale check, so a fractional
-- input is rejected rather than rounded. Addresses and hashes are canonical lowercase hex.
-- The constraints do not implement any workflow: payment, admission, execution and scenario
-- behavior arrive in later milestones and must use these tables through short transactions.

CREATE SCHEMA app;

-- Shared guard functions -------------------------------------------------------------------

CREATE FUNCTION app.reject_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION '% of %.% is not allowed', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'F4002';
END;
$$;

CREATE FUNCTION app.raise_immutable(p_table text, p_column text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION '%.% is immutable', p_table, p_column USING ERRCODE = 'F4001';
END;
$$;

CREATE FUNCTION app.raise_transition(p_table text, p_from text, p_to text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION '% state % -> % is not allowed', p_table, p_from, p_to USING ERRCODE = 'F4003';
END;
$$;

CREATE FUNCTION app.is_uint256(p_value numeric) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT scale(p_value) = 0 AND p_value >= 0
    AND p_value < 115792089237316195423570985008687907853269984665640564039457584007913129639936
$$;

-- demo_runs: one active run; its row serializes the run's transactions and allocates event seq.

CREATE TABLE app.demo_runs (
  id uuid PRIMARY KEY,
  payment_mode text NOT NULL CHECK (payment_mode IN ('simulated', 'base-sepolia')),
  state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE', 'COMPLETED', 'ABANDONED')),
  next_event_seq bigint NOT NULL DEFAULT 1 CHECK (next_event_seq >= 1),
  fixture_hash text NOT NULL CHECK (fixture_hash ~ '^[0-9a-f]{64}$'),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CONSTRAINT demo_runs_ended_iff_terminal CHECK ((state = 'ACTIVE') = (ended_at IS NULL)),
  CONSTRAINT demo_runs_ended_after_start CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE UNIQUE INDEX demo_runs_one_active ON app.demo_runs ((state)) WHERE state = 'ACTIVE';

CREATE FUNCTION app.guard_demo_runs() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'ACTIVE' OR NEW.next_event_seq <> 1 THEN
      RAISE EXCEPTION 'a run starts ACTIVE with next_event_seq 1' USING ERRCODE = 'F4006';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN PERFORM app.raise_immutable('demo_runs', 'id'); END IF;
  IF NEW.payment_mode IS DISTINCT FROM OLD.payment_mode THEN PERFORM app.raise_immutable('demo_runs', 'payment_mode'); END IF;
  IF NEW.fixture_hash IS DISTINCT FROM OLD.fixture_hash THEN PERFORM app.raise_immutable('demo_runs', 'fixture_hash'); END IF;
  IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN PERFORM app.raise_immutable('demo_runs', 'started_at'); END IF;
  IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    PERFORM app.raise_immutable('demo_runs', 'ended_at');
  END IF;
  -- Only the event trigger moves the sequence, one step per event (it runs one trigger level
  -- deeper than a direct UPDATE), so sequences have no gaps.
  IF NEW.next_event_seq <> OLD.next_event_seq
     AND (pg_trigger_depth() < 2 OR NEW.next_event_seq <> OLD.next_event_seq + 1) THEN
    RAISE EXCEPTION 'demo_runs.next_event_seq is allocated only by appending events' USING ERRCODE = 'F4001';
  END IF;
  IF NEW.state <> OLD.state AND NOT (OLD.state = 'ACTIVE' AND NEW.state IN ('COMPLETED', 'ABANDONED')) THEN
    PERFORM app.raise_transition('demo_runs', OLD.state, NEW.state);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER demo_runs_guard BEFORE INSERT OR UPDATE ON app.demo_runs
  FOR EACH ROW EXECUTE FUNCTION app.guard_demo_runs();
CREATE TRIGGER demo_runs_no_delete BEFORE DELETE ON app.demo_runs
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- orders: immutable ownership and input; state machine from docs/03.

CREATE TABLE app.orders (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES app.demo_runs (id),
  buyer_id text NOT NULL CHECK (buyer_id ~ '^[a-z][a-z0-9-]{0,31}$'),
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,128}$'),
  input_hash text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  job_type text NOT NULL CHECK (job_type = 'csv-report-v1'),
  dataset_version text NOT NULL CHECK (dataset_version = 'synthetic-sales-v1'),
  state text NOT NULL DEFAULT 'AWAITING_PAYMENT' CHECK (state IN (
    'AWAITING_PAYMENT', 'PAYMENT_PENDING', 'PAYMENT_UNRESOLVED', 'PAYMENT_REJECTED', 'EXPIRED',
    'QUEUED', 'RUNNING', 'RETRYING', 'COMPLETED', 'FAILED')),
  current_generation integer NOT NULL DEFAULT 0 CHECK (current_generation >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT orders_idempotency UNIQUE (run_id, buyer_id, idempotency_key),
  CONSTRAINT orders_completed_at CHECK ((state = 'COMPLETED') = (completed_at IS NOT NULL))
);

CREATE INDEX orders_run ON app.orders (run_id);

CREATE FUNCTION app.order_transition_allowed(p_from text, p_to text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT (p_from, p_to) IN (
    ('AWAITING_PAYMENT', 'PAYMENT_PENDING'),
    ('AWAITING_PAYMENT', 'EXPIRED'),
    ('PAYMENT_PENDING', 'PAYMENT_UNRESOLVED'),
    ('PAYMENT_PENDING', 'PAYMENT_REJECTED'),
    ('PAYMENT_PENDING', 'QUEUED'),
    ('PAYMENT_UNRESOLVED', 'QUEUED'),
    ('PAYMENT_UNRESOLVED', 'PAYMENT_REJECTED'),
    ('QUEUED', 'RUNNING'),
    ('RUNNING', 'RETRYING'),
    ('RUNNING', 'COMPLETED'),
    ('RUNNING', 'FAILED'),
    ('RETRYING', 'RUNNING'),
    ('RETRYING', 'FAILED')
  )
$$;

CREATE FUNCTION app.guard_orders() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_run_state text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT state INTO v_run_state FROM app.demo_runs WHERE id = NEW.run_id;
    IF v_run_state IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'orders can only be created in an ACTIVE run' USING ERRCODE = 'F4006';
    END IF;
    IF NEW.state <> 'AWAITING_PAYMENT' OR NEW.current_generation <> 0 THEN
      RAISE EXCEPTION 'an order starts AWAITING_PAYMENT at generation 0' USING ERRCODE = 'F4006';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN PERFORM app.raise_immutable('orders', 'id'); END IF;
  IF NEW.run_id IS DISTINCT FROM OLD.run_id THEN PERFORM app.raise_immutable('orders', 'run_id'); END IF;
  IF NEW.buyer_id IS DISTINCT FROM OLD.buyer_id THEN PERFORM app.raise_immutable('orders', 'buyer_id'); END IF;
  IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key THEN PERFORM app.raise_immutable('orders', 'idempotency_key'); END IF;
  IF NEW.input_hash IS DISTINCT FROM OLD.input_hash THEN PERFORM app.raise_immutable('orders', 'input_hash'); END IF;
  IF NEW.job_type IS DISTINCT FROM OLD.job_type THEN PERFORM app.raise_immutable('orders', 'job_type'); END IF;
  IF NEW.dataset_version IS DISTINCT FROM OLD.dataset_version THEN PERFORM app.raise_immutable('orders', 'dataset_version'); END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN PERFORM app.raise_immutable('orders', 'created_at'); END IF;
  IF OLD.completed_at IS NOT NULL AND NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    PERFORM app.raise_immutable('orders', 'completed_at');
  END IF;
  IF NEW.state <> OLD.state AND NOT app.order_transition_allowed(OLD.state, NEW.state) THEN
    PERFORM app.raise_transition('orders', OLD.state, NEW.state);
  END IF;
  -- A delivery claims the next generation as it enters (or re-enters) RUNNING; nothing else moves it.
  IF NEW.current_generation <> OLD.current_generation
     AND NOT (NEW.current_generation = OLD.current_generation + 1 AND NEW.state = 'RUNNING') THEN
    RAISE EXCEPTION 'orders.current_generation advances by one only when a delivery claims RUNNING'
      USING ERRCODE = 'F4005';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER orders_guard BEFORE INSERT OR UPDATE ON app.orders
  FOR EACH ROW EXECUTE FUNCTION app.guard_orders();
CREATE TRIGGER orders_no_delete BEFORE DELETE ON app.orders
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- payment_intents: the immutable quote snapshot, one per order.

CREATE TABLE app.payment_intents (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES app.orders (id),
  network text NOT NULL CHECK (network = 'eip155:84532'),
  asset text NOT NULL CHECK (asset ~ '^0x[0-9a-f]{40}$'),
  pay_to text NOT NULL CHECK (pay_to ~ '^0x[0-9a-f]{40}$'),
  amount_atomic numeric NOT NULL CHECK (app.is_uint256(amount_atomic) AND amount_atomic > 0),
  scheme text NOT NULL CHECK (scheme = 'exact'),
  resource_url text NOT NULL CHECK (resource_url ~ '^https?://[!-~]+$' AND length(resource_url) <= 512),
  quote_expires_at timestamptz NOT NULL,
  confirmation_depth integer NOT NULL CHECK (confirmation_depth BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_intents_one_per_order UNIQUE (order_id),
  CONSTRAINT payment_intents_binding_key UNIQUE (id, order_id, network, asset),
  CONSTRAINT payment_intents_expiry_after_creation CHECK (quote_expires_at > created_at)
);

CREATE FUNCTION app.guard_payment_intents_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.orders WHERE id = NEW.order_id AND state = 'AWAITING_PAYMENT') THEN
    RAISE EXCEPTION 'a quote is created only for an order AWAITING_PAYMENT' USING ERRCODE = 'F4006';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_intents_insert BEFORE INSERT ON app.payment_intents
  FOR EACH ROW EXECUTE FUNCTION app.guard_payment_intents_insert();
CREATE TRIGGER payment_intents_immutable BEFORE UPDATE OR DELETE ON app.payment_intents
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- payments: immutable authorization binding; unique real identity; mode-separated evidence.
-- No column holds a signature or reusable payload; authorization_digest is a SHA-256 fingerprint.

CREATE TABLE app.payments (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES app.orders (id),
  intent_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('simulated', 'base-sepolia')),
  network text NOT NULL,
  asset text NOT NULL,
  payer text NOT NULL CHECK (payer ~ '^0x[0-9a-f]{40}$'),
  nonce text NOT NULL CHECK (nonce ~ '^0x[0-9a-f]{64}$'),
  authorization_digest text NOT NULL CHECK (authorization_digest ~ '^[0-9a-f]{64}$'),
  valid_after numeric NOT NULL CHECK (app.is_uint256(valid_after)),
  valid_before numeric NOT NULL CHECK (app.is_uint256(valid_before)),
  state text NOT NULL DEFAULT 'PREPARED' CHECK (state IN ('PREPARED', 'SUBMITTING', 'SETTLED', 'UNRESOLVED', 'REJECTED')),
  dispatch_started_at timestamptz,
  scan_from_block bigint CHECK (scan_from_block >= 0),
  tx_hash text CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  receipt_block_hash text CHECK (receipt_block_hash ~ '^0x[0-9a-f]{64}$'),
  simulated_receipt_id text CHECK (simulated_receipt_id ~ '^sim_[0-9a-f]{32}$'),
  confirmed_at timestamptz,
  error_code text CHECK (error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_one_per_order UNIQUE (order_id),
  CONSTRAINT payments_intent FOREIGN KEY (intent_id, order_id, network, asset)
    REFERENCES app.payment_intents (id, order_id, network, asset),
  CONSTRAINT payments_validity_window CHECK (valid_before > valid_after),
  CONSTRAINT payments_chain_fields_real_only CHECK (
    mode = 'base-sepolia' OR (tx_hash IS NULL AND receipt_block_hash IS NULL AND scan_from_block IS NULL)),
  CONSTRAINT payments_simulated_fields_simulated_only CHECK (mode = 'simulated' OR simulated_receipt_id IS NULL),
  CONSTRAINT payments_dispatch_marker CHECK (
    state IN ('PREPARED', 'REJECTED') OR dispatch_started_at IS NOT NULL),
  CONSTRAINT payments_real_scan_start CHECK (
    mode <> 'base-sepolia' OR state NOT IN ('SUBMITTING', 'SETTLED', 'UNRESOLVED') OR scan_from_block IS NOT NULL),
  CONSTRAINT payments_settled_evidence CHECK (state <> 'SETTLED' OR (confirmed_at IS NOT NULL AND (
    (mode = 'base-sepolia' AND tx_hash IS NOT NULL AND receipt_block_hash IS NOT NULL)
    OR (mode = 'simulated' AND simulated_receipt_id IS NOT NULL)))),
  CONSTRAINT payments_confirmed_only_when_settled CHECK (confirmed_at IS NULL OR state = 'SETTLED')
);

-- A real EIP-3009 authorization funds at most one order across every run in the retained database.
CREATE UNIQUE INDEX payments_real_authorization_identity ON app.payments (network, asset, payer, nonce)
  WHERE mode = 'base-sepolia';
-- Simulated identities are unique among themselves and never enter the real index.
CREATE UNIQUE INDEX payments_simulated_authorization_identity ON app.payments (network, asset, payer, nonce)
  WHERE mode = 'simulated';
-- A settled transaction is credited to at most one payment (only real rows can carry a hash).
CREATE UNIQUE INDEX payments_credited_transaction ON app.payments (network, tx_hash) WHERE tx_hash IS NOT NULL;
CREATE UNIQUE INDEX payments_simulated_receipt ON app.payments (simulated_receipt_id) WHERE simulated_receipt_id IS NOT NULL;
CREATE INDEX payments_open_outcomes ON app.payments (state) WHERE state IN ('SUBMITTING', 'UNRESOLVED');

CREATE FUNCTION app.payment_transition_allowed(p_from text, p_to text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT (p_from, p_to) IN (
    ('PREPARED', 'SUBMITTING'),
    ('PREPARED', 'REJECTED'),
    ('SUBMITTING', 'SETTLED'),
    ('SUBMITTING', 'UNRESOLVED'),
    ('UNRESOLVED', 'SETTLED'),
    ('UNRESOLVED', 'REJECTED')
  )
$$;

CREATE FUNCTION app.guard_payments() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_run_mode text;
  v_order_state text;
  v_quote_expires_at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT r.payment_mode, o.state INTO v_run_mode, v_order_state
      FROM app.orders o JOIN app.demo_runs r ON r.id = o.run_id WHERE o.id = NEW.order_id;
    IF v_run_mode IS DISTINCT FROM NEW.mode THEN
      RAISE EXCEPTION 'payment mode must match its run' USING ERRCODE = 'F4006';
    END IF;
    IF v_order_state NOT IN ('AWAITING_PAYMENT', 'PAYMENT_PENDING') THEN
      RAISE EXCEPTION 'an authorization binds only to an order awaiting payment' USING ERRCODE = 'F4006';
    END IF;
    SELECT quote_expires_at INTO v_quote_expires_at FROM app.payment_intents WHERE id = NEW.intent_id;
    IF v_quote_expires_at <= now() THEN
      RAISE EXCEPTION 'the quote expired before the authorization was bound' USING ERRCODE = 'F4006';
    END IF;
    IF NEW.state <> 'PREPARED' THEN
      RAISE EXCEPTION 'a payment starts PREPARED' USING ERRCODE = 'F4006';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN PERFORM app.raise_immutable('payments', 'id'); END IF;
  IF NEW.order_id IS DISTINCT FROM OLD.order_id THEN PERFORM app.raise_immutable('payments', 'order_id'); END IF;
  IF NEW.intent_id IS DISTINCT FROM OLD.intent_id THEN PERFORM app.raise_immutable('payments', 'intent_id'); END IF;
  IF NEW.mode IS DISTINCT FROM OLD.mode THEN PERFORM app.raise_immutable('payments', 'mode'); END IF;
  IF NEW.network IS DISTINCT FROM OLD.network THEN PERFORM app.raise_immutable('payments', 'network'); END IF;
  IF NEW.asset IS DISTINCT FROM OLD.asset THEN PERFORM app.raise_immutable('payments', 'asset'); END IF;
  IF NEW.payer IS DISTINCT FROM OLD.payer THEN PERFORM app.raise_immutable('payments', 'payer'); END IF;
  IF NEW.nonce IS DISTINCT FROM OLD.nonce THEN PERFORM app.raise_immutable('payments', 'nonce'); END IF;
  IF NEW.authorization_digest IS DISTINCT FROM OLD.authorization_digest THEN PERFORM app.raise_immutable('payments', 'authorization_digest'); END IF;
  IF NEW.valid_after IS DISTINCT FROM OLD.valid_after THEN PERFORM app.raise_immutable('payments', 'valid_after'); END IF;
  IF NEW.valid_before IS DISTINCT FROM OLD.valid_before THEN PERFORM app.raise_immutable('payments', 'valid_before'); END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN PERFORM app.raise_immutable('payments', 'created_at'); END IF;
  -- Evidence columns are written once.
  IF OLD.dispatch_started_at IS NOT NULL AND NEW.dispatch_started_at IS DISTINCT FROM OLD.dispatch_started_at THEN PERFORM app.raise_immutable('payments', 'dispatch_started_at'); END IF;
  IF OLD.scan_from_block IS NOT NULL AND NEW.scan_from_block IS DISTINCT FROM OLD.scan_from_block THEN PERFORM app.raise_immutable('payments', 'scan_from_block'); END IF;
  IF OLD.tx_hash IS NOT NULL AND NEW.tx_hash IS DISTINCT FROM OLD.tx_hash THEN PERFORM app.raise_immutable('payments', 'tx_hash'); END IF;
  IF OLD.receipt_block_hash IS NOT NULL AND NEW.receipt_block_hash IS DISTINCT FROM OLD.receipt_block_hash THEN PERFORM app.raise_immutable('payments', 'receipt_block_hash'); END IF;
  IF OLD.simulated_receipt_id IS NOT NULL AND NEW.simulated_receipt_id IS DISTINCT FROM OLD.simulated_receipt_id THEN PERFORM app.raise_immutable('payments', 'simulated_receipt_id'); END IF;
  IF OLD.confirmed_at IS NOT NULL AND NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at THEN PERFORM app.raise_immutable('payments', 'confirmed_at'); END IF;
  IF NEW.state <> OLD.state AND NOT app.payment_transition_allowed(OLD.state, NEW.state) THEN
    PERFORM app.raise_transition('payments', OLD.state, NEW.state);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_guard BEFORE INSERT OR UPDATE ON app.payments
  FOR EACH ROW EXECUTE FUNCTION app.guard_payments();
CREATE TRIGGER payments_no_delete BEFORE DELETE ON app.payments
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- simulated_settlements: the simulator's own committed journal; never chain evidence.

CREATE TABLE app.simulated_settlements (
  network text NOT NULL CHECK (network = 'eip155:84532'),
  asset text NOT NULL CHECK (asset ~ '^0x[0-9a-f]{40}$'),
  payer text NOT NULL CHECK (payer ~ '^0x[0-9a-f]{40}$'),
  nonce text NOT NULL CHECK (nonce ~ '^0x[0-9a-f]{64}$'),
  simulated_receipt_id text NOT NULL CHECK (simulated_receipt_id ~ '^sim_[0-9a-f]{32}$'),
  pay_to text NOT NULL CHECK (pay_to ~ '^0x[0-9a-f]{40}$'),
  amount_atomic numeric NOT NULL CHECK (app.is_uint256(amount_atomic) AND amount_atomic > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT simulated_settlements_identity PRIMARY KEY (network, asset, payer, nonce),
  CONSTRAINT simulated_settlements_receipt UNIQUE (simulated_receipt_id)
);

CREATE TRIGGER simulated_settlements_immutable BEFORE UPDATE OR DELETE ON app.simulated_settlements
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- admission_outbox: one durable queue notification per paid admission.

CREATE TABLE app.admission_outbox (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES app.orders (id),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'DELIVERED')),
  dispatch_attempts integer NOT NULL DEFAULT 0 CHECK (dispatch_attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  last_error_code text CHECK (last_error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admission_outbox_one_per_order UNIQUE (order_id),
  CONSTRAINT admission_outbox_delivered CHECK ((state = 'DELIVERED') = (delivered_at IS NOT NULL))
);

CREATE INDEX admission_outbox_pending ON app.admission_outbox (next_attempt_at) WHERE state = 'PENDING';

CREATE FUNCTION app.guard_admission_outbox() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' OR NEW.dispatch_attempts <> 0 THEN
      RAISE EXCEPTION 'an outbox row starts PENDING with no attempts' USING ERRCODE = 'F4006';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN PERFORM app.raise_immutable('admission_outbox', 'id'); END IF;
  IF NEW.order_id IS DISTINCT FROM OLD.order_id THEN PERFORM app.raise_immutable('admission_outbox', 'order_id'); END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN PERFORM app.raise_immutable('admission_outbox', 'created_at'); END IF;
  IF OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS DISTINCT FROM OLD.delivered_at THEN PERFORM app.raise_immutable('admission_outbox', 'delivered_at'); END IF;
  IF NEW.dispatch_attempts < OLD.dispatch_attempts THEN
    RAISE EXCEPTION 'admission_outbox.dispatch_attempts cannot decrease' USING ERRCODE = 'F4001';
  END IF;
  IF NEW.state <> OLD.state AND NOT (OLD.state = 'PENDING' AND NEW.state = 'DELIVERED') THEN
    PERFORM app.raise_transition('admission_outbox', OLD.state, NEW.state);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER admission_outbox_guard BEFORE INSERT OR UPDATE ON app.admission_outbox
  FOR EACH ROW EXECUTE FUNCTION app.guard_admission_outbox();
CREATE TRIGGER admission_outbox_no_delete BEFORE DELETE ON app.admission_outbox
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- job_attempts: one row per claimed generation; diagnostic history.

CREATE TABLE app.job_attempts (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES app.orders (id),
  generation integer NOT NULL CHECK (generation >= 1),
  queue_job_id text NOT NULL CHECK (queue_job_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  queue_retry_count integer NOT NULL CHECK (queue_retry_count >= 0),
  state text NOT NULL DEFAULT 'CLAIMED' CHECK (state IN ('CLAIMED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'STALE', 'ABANDONED')),
  checkpoint text CHECK (checkpoint ~ '^[a-z][a-z0-9_]{0,63}$'),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_code text CHECK (error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  CONSTRAINT job_attempts_generation UNIQUE (order_id, generation),
  CONSTRAINT job_attempts_finished CHECK ((state IN ('SUCCEEDED', 'FAILED', 'STALE', 'ABANDONED')) = (finished_at IS NOT NULL))
);

CREATE FUNCTION app.guard_job_attempts() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_current integer;
BEGIN
  -- FOR SHARE: a concurrent claim cannot advance the generation until this transaction ends.
  SELECT current_generation INTO v_current FROM app.orders WHERE id = NEW.order_id FOR SHARE;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'CLAIMED' THEN
      RAISE EXCEPTION 'an attempt starts CLAIMED' USING ERRCODE = 'F4006';
    END IF;
    IF NEW.generation IS DISTINCT FROM v_current THEN
      RAISE EXCEPTION 'an attempt can only be recorded for the order''s current generation' USING ERRCODE = 'F4005';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN PERFORM app.raise_immutable('job_attempts', 'id'); END IF;
  IF NEW.order_id IS DISTINCT FROM OLD.order_id THEN PERFORM app.raise_immutable('job_attempts', 'order_id'); END IF;
  IF NEW.generation IS DISTINCT FROM OLD.generation THEN PERFORM app.raise_immutable('job_attempts', 'generation'); END IF;
  IF NEW.queue_job_id IS DISTINCT FROM OLD.queue_job_id THEN PERFORM app.raise_immutable('job_attempts', 'queue_job_id'); END IF;
  IF NEW.queue_retry_count IS DISTINCT FROM OLD.queue_retry_count THEN PERFORM app.raise_immutable('job_attempts', 'queue_retry_count'); END IF;
  IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN PERFORM app.raise_immutable('job_attempts', 'started_at'); END IF;
  IF OLD.finished_at IS NOT NULL AND NEW.finished_at IS DISTINCT FROM OLD.finished_at THEN PERFORM app.raise_immutable('job_attempts', 'finished_at'); END IF;
  IF NEW.state <> OLD.state AND NOT (OLD.state, NEW.state) IN (
      ('CLAIMED', 'RUNNING'), ('CLAIMED', 'STALE'), ('CLAIMED', 'ABANDONED'), ('CLAIMED', 'FAILED'),
      ('RUNNING', 'SUCCEEDED'), ('RUNNING', 'FAILED'), ('RUNNING', 'STALE'), ('RUNNING', 'ABANDONED')) THEN
    PERFORM app.raise_transition('job_attempts', OLD.state, NEW.state);
  END IF;
  -- Only the current generation can succeed; a superseded attempt ends STALE or ABANDONED.
  IF NEW.state = 'SUCCEEDED' AND OLD.state <> 'SUCCEEDED' AND NEW.generation IS DISTINCT FROM v_current THEN
    RAISE EXCEPTION 'a superseded generation cannot succeed' USING ERRCODE = 'F4005';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER job_attempts_guard BEFORE INSERT OR UPDATE ON app.job_attempts
  FOR EACH ROW EXECUTE FUNCTION app.guard_job_attempts();
CREATE TRIGGER job_attempts_no_delete BEFORE DELETE ON app.job_attempts
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- results: one immutable canonical report per order. The text column keeps the exact characters
-- (never re-serialized through jsonb); the checks bind the hash and length to its UTF-8 bytes.

CREATE TABLE app.results (
  order_id uuid PRIMARY KEY REFERENCES app.orders (id),
  generation integer NOT NULL CHECK (generation >= 1),
  report_version text NOT NULL CHECK (report_version = 'csv-report-v1'),
  canonical_json_text text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 2 AND 65536),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT results_hash_matches_bytes CHECK (sha256 = encode(sha256(convert_to(canonical_json_text, 'UTF8')), 'hex')),
  CONSTRAINT results_length_matches_bytes CHECK (byte_length = octet_length(convert_to(canonical_json_text, 'UTF8'))),
  CONSTRAINT results_compact_object CHECK (left(canonical_json_text, 1) = '{' AND right(canonical_json_text, 1) = '}')
);

CREATE FUNCTION app.guard_results_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- FOR SHARE: a concurrent claim cannot advance the generation until this transaction ends.
  PERFORM 1 FROM app.orders WHERE id = NEW.order_id AND current_generation = NEW.generation FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'only the order''s current generation can publish its result' USING ERRCODE = 'F4005';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER results_insert BEFORE INSERT ON app.results
  FOR EACH ROW EXECUTE FUNCTION app.guard_results_insert();
CREATE TRIGGER results_immutable BEFORE UPDATE OR DELETE ON app.results
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- Deferred invariants, checked at commit -----------------------------------------------------
-- Binding moves the order to PAYMENT_PENDING; settlement, paid admission and the outbox row are
-- inseparable; rejection is recorded on both rows; completion and the current generation's result
-- are inseparable. Each side checks the other when the transaction commits.

CREATE FUNCTION app.check_order_invariants() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_state text;
BEGIN
  SELECT state INTO v_state FROM app.orders WHERE id = NEW.id;
  IF v_state IN ('QUEUED', 'RUNNING', 'RETRYING', 'COMPLETED', 'FAILED') THEN
    IF NOT EXISTS (SELECT 1 FROM app.admission_outbox WHERE order_id = NEW.id) THEN
      RAISE EXCEPTION 'an admitted order needs its admission outbox row in the same transaction' USING ERRCODE = 'F4004';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.payments WHERE order_id = NEW.id AND state = 'SETTLED') THEN
      RAISE EXCEPTION 'an admitted order needs a SETTLED payment' USING ERRCODE = 'F4004';
    END IF;
  END IF;
  IF v_state = 'COMPLETED' AND NOT EXISTS (SELECT 1 FROM app.results WHERE order_id = NEW.id) THEN
    RAISE EXCEPTION 'a completed order needs its result in the same transaction' USING ERRCODE = 'F4004';
  END IF;
  -- Payment-side states follow the payment row; an absent outcome is never a rejection.
  IF v_state = 'PAYMENT_PENDING' AND NOT EXISTS (SELECT 1 FROM app.payments WHERE order_id = NEW.id) THEN
    RAISE EXCEPTION 'PAYMENT_PENDING needs a bound authorization' USING ERRCODE = 'F4004';
  END IF;
  IF v_state = 'PAYMENT_UNRESOLVED'
     AND NOT EXISTS (SELECT 1 FROM app.payments WHERE order_id = NEW.id AND state IN ('SUBMITTING', 'UNRESOLVED')) THEN
    RAISE EXCEPTION 'PAYMENT_UNRESOLVED needs a dispatched payment without a known outcome' USING ERRCODE = 'F4004';
  END IF;
  IF v_state = 'PAYMENT_REJECTED' AND NOT EXISTS (SELECT 1 FROM app.payments WHERE order_id = NEW.id AND state = 'REJECTED') THEN
    RAISE EXCEPTION 'PAYMENT_REJECTED needs a REJECTED payment' USING ERRCODE = 'F4004';
  END IF;
  IF v_state = 'EXPIRED' AND EXISTS (SELECT 1 FROM app.payments WHERE order_id = NEW.id) THEN
    RAISE EXCEPTION 'an order with a bound authorization cannot expire' USING ERRCODE = 'F4004';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER orders_admission_and_completion AFTER UPDATE OF state ON app.orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_order_invariants();

CREATE FUNCTION app.check_payment_order_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_payment text;
  v_order text;
BEGIN
  SELECT p.state, o.state INTO v_payment, v_order FROM app.payments p JOIN app.orders o ON o.id = p.order_id WHERE p.id = NEW.id;
  IF v_order = 'AWAITING_PAYMENT' THEN
    RAISE EXCEPTION 'binding an authorization moves its order to PAYMENT_PENDING in the same transaction' USING ERRCODE = 'F4004';
  END IF;
  IF v_payment = 'SETTLED' AND v_order NOT IN ('QUEUED', 'RUNNING', 'RETRYING', 'COMPLETED', 'FAILED') THEN
    RAISE EXCEPTION 'a settled payment and its paid admission commit together' USING ERRCODE = 'F4004';
  END IF;
  IF v_payment = 'REJECTED' AND v_order <> 'PAYMENT_REJECTED' THEN
    RAISE EXCEPTION 'a rejected payment and its order''s rejection commit together' USING ERRCODE = 'F4004';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER payments_order_state AFTER INSERT OR UPDATE OF state ON app.payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payment_order_state();

CREATE FUNCTION app.check_outbox_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.orders WHERE id = NEW.order_id
                 AND state IN ('QUEUED', 'RUNNING', 'RETRYING', 'COMPLETED', 'FAILED')) THEN
    RAISE EXCEPTION 'an outbox row needs its order admitted in the same transaction' USING ERRCODE = 'F4004';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER admission_outbox_requires_admission AFTER INSERT ON app.admission_outbox
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_outbox_admission();

CREATE FUNCTION app.check_result_completion() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.orders WHERE id = NEW.order_id AND state = 'COMPLETED' AND current_generation = NEW.generation) THEN
    RAISE EXCEPTION 'a result needs its order COMPLETED at the same generation in the same transaction' USING ERRCODE = 'F4004';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER results_require_completion AFTER INSERT ON app.results
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_result_completion();

-- events: append-only, ordered per run by a sequence allocated from the locked run row.

CREATE TABLE app.events (
  run_id uuid NOT NULL REFERENCES app.demo_runs (id),
  seq bigint NOT NULL CHECK (seq >= 1),
  event_type text NOT NULL CHECK (event_type ~ '^[a-z]+(\.[a-z_]+)+$' AND length(event_type) <= 64),
  entity_type text NOT NULL CHECK (entity_type IN ('run', 'order', 'payment', 'attempt', 'result', 'scenario', 'buyer', 'queue', 'worker')),
  entity_id text NOT NULL CHECK (entity_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  correlation_id text CHECK (correlation_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  actor text NOT NULL CHECK (actor IN ('operator', 'api', 'buyer', 'dispatcher', 'reconciler', 'worker', 'supervisor')),
  mode text NOT NULL CHECK (mode IN ('simulated', 'base-sepolia')),
  safe_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT events_pk PRIMARY KEY (run_id, seq),
  CONSTRAINT events_payload_object CHECK (jsonb_typeof(safe_payload) = 'object'),
  -- jsonb renders with spaces, so this backstop leaves headroom over the guard's 4 KiB of compact JSON.
  CONSTRAINT events_payload_size CHECK (octet_length(safe_payload::text) <= 8192),
  -- A backstop below the application allowlist: payload keys never name credentials or payloads.
  CONSTRAINT events_payload_denied_keys CHECK (NOT (safe_payload ?| ARRAY[
    'signature', 'authorization', 'payload', 'paymentPayload', 'paymentSignature', 'privateKey', 'secret',
    'password', 'token', 'bearer', 'cookie', 'mnemonic', 'headers', 'rpcUrl']))
);

-- The sequence is allocated here, never supplied: the UPDATE takes (or reuses) the run row lock,
-- which this transaction then holds until commit, so a run's events commit in sequence order and a
-- reader resuming after seq N can never later see a smaller sequence appear. A rolled-back
-- transaction rolls back its allocation too, so sequences have no gaps.
CREATE FUNCTION app.assign_event_seq() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_mode text;
BEGIN
  IF NEW.seq IS NOT NULL THEN
    RAISE EXCEPTION 'events.seq is assigned by the database' USING ERRCODE = 'F4006';
  END IF;
  UPDATE app.demo_runs SET next_event_seq = next_event_seq + 1 WHERE id = NEW.run_id
    RETURNING next_event_seq - 1, payment_mode INTO NEW.seq, v_mode;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'events need an existing run' USING ERRCODE = 'F4006';
  END IF;
  IF NEW.mode IS NOT NULL AND NEW.mode <> v_mode THEN
    RAISE EXCEPTION 'event mode must match its run' USING ERRCODE = 'F4006';
  END IF;
  NEW.mode := v_mode;
  RETURN NEW;
END;
$$;

CREATE TRIGGER events_assign_seq BEFORE INSERT ON app.events
  FOR EACH ROW EXECUTE FUNCTION app.assign_event_seq();
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON app.events
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- lab_commands: fixed command enum, consumed once; never arbitrary execution.

CREATE TABLE app.lab_commands (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES app.demo_runs (id),
  target text NOT NULL CHECK (target IN ('api', 'buyer', 'worker_supervisor')),
  command text NOT NULL CHECK (command IN ('purchase', 'drop_response', 'duplicate_purchase', 'crash_worker', 'restart_recover')),
  checkpoint text CHECK (checkpoint IN (
    'after_intent_commit', 'after_authorization_binding', 'after_settlement_observed_before_admission_commit',
    'after_admission_commit_before_http_response', 'worker_after_claim', 'worker_before_result_commit')),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'APPLIED', 'CANCELLED')),
  issued_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  CONSTRAINT lab_commands_target_command CHECK ((target, command) IN (
    ('buyer', 'purchase'), ('buyer', 'duplicate_purchase'), ('api', 'drop_response'),
    ('worker_supervisor', 'crash_worker'), ('worker_supervisor', 'restart_recover'))),
  CONSTRAINT lab_commands_applied CHECK ((state = 'APPLIED') = (applied_at IS NOT NULL))
);

CREATE UNIQUE INDEX lab_commands_one_pending ON app.lab_commands (run_id, target, command) WHERE state = 'PENDING';

CREATE FUNCTION app.guard_lab_commands() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' THEN
      RAISE EXCEPTION 'a lab command starts PENDING' USING ERRCODE = 'F4006';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.run_id, NEW.target, NEW.command, NEW.issued_at) IS DISTINCT FROM (OLD.id, OLD.run_id, OLD.target, OLD.command, OLD.issued_at)
     OR NEW.checkpoint IS DISTINCT FROM OLD.checkpoint THEN
    PERFORM app.raise_immutable('lab_commands', 'command');
  END IF;
  IF NEW.state <> OLD.state AND NOT (OLD.state = 'PENDING' AND NEW.state IN ('APPLIED', 'CANCELLED')) THEN
    PERFORM app.raise_transition('lab_commands', OLD.state, NEW.state);
  END IF;
  IF OLD.applied_at IS NOT NULL AND NEW.applied_at IS DISTINCT FROM OLD.applied_at THEN PERFORM app.raise_immutable('lab_commands', 'applied_at'); END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER lab_commands_guard BEFORE INSERT OR UPDATE ON app.lab_commands
  FOR EACH ROW EXECUTE FUNCTION app.guard_lab_commands();
CREATE TRIGGER lab_commands_no_delete BEFORE DELETE ON app.lab_commands
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- lab_checkpoints: named deterministic barriers.

CREATE TABLE app.lab_checkpoints (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES app.demo_runs (id),
  actor text NOT NULL CHECK (actor IN ('api', 'buyer', 'worker')),
  name text NOT NULL CHECK (name IN (
    'after_intent_commit', 'after_authorization_binding', 'after_settlement_observed_before_admission_commit',
    'after_admission_commit_before_http_response', 'worker_after_claim', 'worker_before_result_commit')),
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  reached_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  CONSTRAINT lab_checkpoints_once UNIQUE (run_id, actor, name, generation),
  CONSTRAINT lab_checkpoints_release_order CHECK (released_at IS NULL OR released_at >= reached_at)
);

CREATE FUNCTION app.guard_lab_checkpoints() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.id, NEW.run_id, NEW.actor, NEW.name, NEW.generation, NEW.reached_at)
     IS DISTINCT FROM (OLD.id, OLD.run_id, OLD.actor, OLD.name, OLD.generation, OLD.reached_at) THEN
    PERFORM app.raise_immutable('lab_checkpoints', 'checkpoint');
  END IF;
  IF OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    PERFORM app.raise_immutable('lab_checkpoints', 'released_at');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER lab_checkpoints_guard BEFORE UPDATE ON app.lab_checkpoints
  FOR EACH ROW EXECUTE FUNCTION app.guard_lab_checkpoints();
CREATE TRIGGER lab_checkpoints_no_delete BEFORE DELETE ON app.lab_checkpoints
  FOR EACH ROW EXECUTE FUNCTION app.reject_append_only();

-- local_sessions: hashes of local operator/buyer credentials; no account system.

CREATE TABLE app.local_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  role text NOT NULL CHECK (role IN ('operator', 'buyer')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT local_sessions_expiry CHECK (expires_at > created_at)
);

CREATE FUNCTION app.guard_local_sessions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.token_hash, NEW.role, NEW.created_at) IS DISTINCT FROM (OLD.token_hash, OLD.role, OLD.created_at) THEN
    PERFORM app.raise_immutable('local_sessions', 'session');
  END IF;
  IF NEW.expires_at > OLD.expires_at THEN
    RAISE EXCEPTION 'local_sessions.expires_at cannot be extended' USING ERRCODE = 'F4001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER local_sessions_guard BEFORE UPDATE ON app.local_sessions
  FOR EACH ROW EXECUTE FUNCTION app.guard_local_sessions();

-- TRUNCATE skips row-level triggers; refuse it on every table whose rows are never deleted.
CREATE TRIGGER demo_runs_no_truncate BEFORE TRUNCATE ON app.demo_runs FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER orders_no_truncate BEFORE TRUNCATE ON app.orders FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER payment_intents_no_truncate BEFORE TRUNCATE ON app.payment_intents FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER payments_no_truncate BEFORE TRUNCATE ON app.payments FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER simulated_settlements_no_truncate BEFORE TRUNCATE ON app.simulated_settlements FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER admission_outbox_no_truncate BEFORE TRUNCATE ON app.admission_outbox FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER job_attempts_no_truncate BEFORE TRUNCATE ON app.job_attempts FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER results_no_truncate BEFORE TRUNCATE ON app.results FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON app.events FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER lab_commands_no_truncate BEFORE TRUNCATE ON app.lab_commands FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
CREATE TRIGGER lab_checkpoints_no_truncate BEFORE TRUNCATE ON app.lab_checkpoints FOR EACH STATEMENT EXECUTE FUNCTION app.reject_append_only();
