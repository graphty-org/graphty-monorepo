-- Rows written are what the Workers Paid plan caps, and D1 counts each index entry an insert adds as a row written
-- (#11610). inv_variant_inputs served only a variant's lookups by inputs key, which no client sends (every client
-- sends the placeholder '-'); each of its lookups starts with the variant, which inv_variant_started serves too. It
-- cost one row written on every invocation.
DROP INDEX IF EXISTS inv_variant_inputs;
