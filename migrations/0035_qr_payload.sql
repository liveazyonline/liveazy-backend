-- The society's QR is kept as the text inside it, not as a picture: the resident app draws the QR
-- itself, with each bill's amount and reference filled in when the QR allows it. Optional: without
-- it, the QR is made from the UPI ID and name. Pictures uploaded so far are no longer used.
ALTER TABLE society_payment_settings ADD COLUMN qr_payload text CHECK (char_length(qr_payload) <= 1000);
ALTER TABLE society_payment_settings DROP COLUMN qr_key;
