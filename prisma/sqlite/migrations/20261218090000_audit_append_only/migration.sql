-- Trilha de auditoria append-only no SQLite (sem roles): triggers abortam
-- UPDATE/DELETE nas tabelas da trilha. A escrita (INSERT) segue livre.
CREATE TRIGGER IF NOT EXISTS audit_audit_events_no_update
BEFORE UPDATE ON audit_audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_audit_events is append-only (UPDATE bloqueado)');
END;

CREATE TRIGGER IF NOT EXISTS audit_audit_events_no_delete
BEFORE DELETE ON audit_audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_audit_events is append-only (DELETE bloqueado)');
END;

CREATE TRIGGER IF NOT EXISTS audit_security_events_no_update
BEFORE UPDATE ON audit_security_events
BEGIN
  SELECT RAISE(ABORT, 'audit_security_events is append-only (UPDATE bloqueado)');
END;

CREATE TRIGGER IF NOT EXISTS audit_security_events_no_delete
BEFORE DELETE ON audit_security_events
BEGIN
  SELECT RAISE(ABORT, 'audit_security_events is append-only (DELETE bloqueado)');
END;
