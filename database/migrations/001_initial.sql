-- Chạy một lần bằng chủ sở hữu schema; không dùng tài khoản backend.
BEGIN;
CREATE SCHEMA door;
REVOKE ALL ON SCHEMA door FROM PUBLIC;

CREATE TABLE door.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name text NOT NULL CHECK (btrim(display_name) <> ''),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE door.devices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (btrim(name) <> ''),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    last_seen_at timestamptz,
    desired_permissions_version bigint NOT NULL DEFAULT 0 CHECK (desired_permissions_version >= 0),
    acknowledged_permissions_version bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (acknowledged_permissions_version BETWEEN 0 AND desired_permissions_version)
);

CREATE TABLE door.access_permissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES door.users(id) ON DELETE RESTRICT,
    device_id uuid NOT NULL REFERENCES door.devices(id) ON DELETE RESTRICT,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    valid_from timestamptz,
    valid_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, device_id),
    CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_until > valid_from)
);
CREATE INDEX permissions_device_idx ON door.access_permissions(device_id);

CREATE TABLE door.access_events (
    -- UUID do thiết bị tạo và giữ nguyên khi gửi lại.
    id uuid PRIMARY KEY,
    device_id uuid NOT NULL REFERENCES door.devices(id) ON DELETE RESTRICT,
    user_id uuid REFERENCES door.users(id) ON DELETE RESTRICT,
    method text NOT NULL CHECK (method IN ('face', 'pin', 'face_and_pin')),
    result text NOT NULL CHECK (result IN ('granted', 'denied')),
    occurred_at timestamptz,
    received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_device_time_idx ON door.access_events(device_id, received_at DESC);
CREATE INDEX events_user_time_idx ON door.access_events(user_id, received_at DESC);

CREATE TABLE door.device_commands (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id uuid NOT NULL REFERENCES door.devices(id) ON DELETE RESTRICT,
    user_id uuid REFERENCES door.users(id) ON DELETE RESTRICT,
    command_type text NOT NULL CHECK (command_type IN ('enroll_face', 'delete_face', 'sync_permissions')),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'acknowledged', 'failed', 'expired')),
    target_version bigint,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    sent_at timestamptz,
    acknowledged_at timestamptz,
    error_code text,
    CHECK (expires_at > created_at),
    CHECK ((command_type = 'sync_permissions' AND user_id IS NULL AND target_version IS NOT NULL AND target_version >= 0)
        OR (command_type IN ('enroll_face', 'delete_face') AND user_id IS NOT NULL AND target_version IS NULL)),
    CHECK ((status = 'acknowledged') = (acknowledged_at IS NOT NULL)),
    CHECK (status <> 'sent' OR sent_at IS NOT NULL),
    CHECK (error_code IS NULL OR status = 'failed')
);
CREATE INDEX commands_pending_idx ON door.device_commands(device_id, created_at)
    WHERE status IN ('pending', 'sent');
CREATE INDEX commands_user_idx ON door.device_commands(user_id);

CREATE FUNCTION door.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER touch_users BEFORE UPDATE ON door.users
    FOR EACH ROW EXECUTE FUNCTION door.touch_updated_at();
CREATE TRIGGER touch_devices BEFORE UPDATE ON door.devices
    FOR EACH ROW EXECUTE FUNCTION door.touch_updated_at();
CREATE TRIGGER touch_permissions BEFORE UPDATE ON door.access_permissions
    FOR EACH ROW EXECUTE FUNCTION door.touch_updated_at();
CREATE TRIGGER touch_commands BEFORE UPDATE ON door.device_commands
    FOR EACH ROW EXECUTE FUNCTION door.touch_updated_at();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA door FROM PUBLIC;
COMMIT;
