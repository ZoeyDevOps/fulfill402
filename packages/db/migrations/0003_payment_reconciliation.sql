-- 0003_payment_reconciliation: durable state of the settlement reconciler (docs/M3_DECISIONS.md,
-- ADR-047 to ADR-049).
--
-- Runs once, as the migration role, inside one transaction opened by the migration runner. It adds
-- one table and its guard. It changes no existing table, rule or row: orders, payments, outbox rows,
-- attempts, results and events written under 0001 and 0002 keep their values and trace version.

-- One row per open payment the reconciler has examined. It is scheduling and scan state, not a
-- payment outcome: only the admission transaction changes a payment.
--  * checks and next_check_at schedule the payment. A pass takes due payments, least recently
--    scheduled first, and moves each one it examined back by a bounded backoff, so payments that
--    stay unresolved cannot hold every pass (D3).
--  * scan_cursor (real payments only) is the first block a later pass must still read. It never
--    moves back and never precedes the payment's recorded scan_from_block.
--  * candidate_tx_hash (real payments only) is the transaction an earlier pass found consuming this
--    authorization in a confirmed block. It is kept, never replaced, so a scan that ran out of reads
--    cannot forget evidence it already saw (D2).
CREATE TABLE app.payment_reconciliation (
  payment_id uuid PRIMARY KEY REFERENCES app.payments (id),
  checks integer NOT NULL CHECK (checks >= 1),
  next_check_at timestamptz NOT NULL,
  last_outcome text NOT NULL CHECK (last_outcome ~ '^[a-z][a-z0-9_]{0,63}$'),
  scan_cursor bigint CHECK (scan_cursor >= 0),
  candidate_tx_hash text CHECK (candidate_tx_hash ~ '^0x[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX payment_reconciliation_due ON app.payment_reconciliation (next_check_at);

CREATE FUNCTION app.guard_payment_reconciliation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_mode text;
  v_scan_from bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_reconciliation rows are retained' USING ERRCODE = 'F4007';
  END IF;
  SELECT mode, scan_from_block INTO v_mode, v_scan_from FROM app.payments WHERE id = NEW.payment_id;
  IF (NEW.scan_cursor IS NOT NULL OR NEW.candidate_tx_hash IS NOT NULL) AND v_mode IS DISTINCT FROM 'base-sepolia' THEN
    RAISE EXCEPTION 'chain scan progress belongs to real payments only' USING ERRCODE = 'F4007';
  END IF;
  IF NEW.scan_cursor IS NOT NULL AND (v_scan_from IS NULL OR NEW.scan_cursor < v_scan_from) THEN
    RAISE EXCEPTION 'a scan cannot start before the payment''s recorded start block' USING ERRCODE = 'F4007';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.payment_id IS DISTINCT FROM OLD.payment_id THEN PERFORM app.raise_immutable('payment_reconciliation', 'payment_id'); END IF;
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN PERFORM app.raise_immutable('payment_reconciliation', 'created_at'); END IF;
    IF OLD.candidate_tx_hash IS NOT NULL AND NEW.candidate_tx_hash IS DISTINCT FROM OLD.candidate_tx_hash THEN
      PERFORM app.raise_immutable('payment_reconciliation', 'candidate_tx_hash');
    END IF;
    IF OLD.scan_cursor IS NOT NULL AND (NEW.scan_cursor IS NULL OR NEW.scan_cursor < OLD.scan_cursor) THEN
      RAISE EXCEPTION 'a scan cursor never moves back' USING ERRCODE = 'F4007';
    END IF;
    IF NEW.checks < OLD.checks THEN
      RAISE EXCEPTION 'the check count never decreases' USING ERRCODE = 'F4007';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER payment_reconciliation_guard BEFORE INSERT OR UPDATE OR DELETE ON app.payment_reconciliation
  FOR EACH ROW EXECUTE FUNCTION app.guard_payment_reconciliation();
