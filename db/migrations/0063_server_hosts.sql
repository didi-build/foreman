-- 0063: which of the provider's servers each day of server use was read from (ADR 0132, D-650).
-- Never edit an earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- DigitalOcean replaces a server with a new one under a new id, and no longer lists the old one. It
-- still answers for the old id for about two weeks, so the next daily check can read the old
-- server's last hours when it knows the id.
alter table factory.server_use_days add column hosts text[] not null default '{}';
