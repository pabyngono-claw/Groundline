-- Offline send queue: the phone gives each message a clientId, so a message sent twice (retry after a lost reply) is stored once.
ALTER TABLE messages ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX messages_client ON messages(job_id, client_id) WHERE client_id IS NOT NULL;
