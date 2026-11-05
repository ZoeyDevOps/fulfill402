-- 0002_pre_claim_failure: a paid order whose queue notification was exhausted before any delivery
-- committed a claim may fail (QUEUED -> FAILED). See docs/M3_DECISIONS.md, ADR-045.
--
-- Runs once, as the migration role, inside the migration runner's transaction. It changes no row
-- and no other rule. An order leaves QUEUED only by a claim (RUNNING at generation 1) or by this
-- transition, so it fails here at generation 0, with no attempt and no result. FAILED describes
-- execution only: the deferred admission checks still require the order's SETTLED payment and its
-- outbox row, and nothing reverses the payment.
CREATE OR REPLACE FUNCTION app.order_transition_allowed(p_from text, p_to text) RETURNS boolean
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
    ('QUEUED', 'FAILED'),
    ('RUNNING', 'RETRYING'),
    ('RUNNING', 'COMPLETED'),
    ('RUNNING', 'FAILED'),
    ('RETRYING', 'RUNNING'),
    ('RETRYING', 'FAILED')
  )
$$;
