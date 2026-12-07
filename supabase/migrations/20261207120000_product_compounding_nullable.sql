-- ADR-028 amendment: compounding is null when the bank does not state a frequency.
-- NULL passes the existing check: a CHECK fails only when its expression is false.
alter table products alter column compounding drop not null;
