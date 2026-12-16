-- BILLING §7: proration credits are negative PRORATION invoice items (P6-7).
-- Same rules as before (quantity > 0, amount = quantity * unit); negatives now also allowed for PRORATION.
ALTER TABLE invoice_items DROP CONSTRAINT invoice_items_amount_ck;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_amount_ck CHECK (
  quantity > 0 AND amount_minor = quantity * unit_amount_minor
  AND (amount_minor >= 0 OR type IN ('DISCOUNT','ADJUSTMENT','PRORATION')));
