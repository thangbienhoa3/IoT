import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api, errorText } from "./api.js";
import type { Session } from "./types.js";
import { Alert, Button, Card, Field, Input } from "./ui.js";

type Enrollment = { enrollment: string; qr: string; manual: string };

export function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const codeRef = useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<Enrollment>();
  const [totpRequired, setTotpRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (totpRequired) codeRef.current?.focus();
  }, [totpRequired]);

  useEffect(() => {
    if (!setup) return;
    const timeout = window.setTimeout(() => {
      resetStep();
      setError("Mã QR đã hết hạn. Hãy đăng nhập lại.");
    }, 300_000);
    return () => window.clearTimeout(timeout);
  }, [setup]);

  function resetStep() {
    setSetup(undefined);
    setTotpRequired(false);
    setCode("");
    setPassword("");
    setNotice("");
    setError("");
  }

  async function login(event: FormEvent) {
    event.preventDefault();
    if (totpRequired && !/^[0-9]{6}$/.test(code)) {
      setNotice("");
      setError("Mã xác thực phải gồm đúng 6 chữ số.");
      codeRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    let keepPassword = false;
    try {
      const result = await api<Session | Enrollment>("auth/login", () => {}, {
        body: {
          username, password,
          setup: window.isSecureContext,
          enrollment: setup?.enrollment,
          code: totpRequired ? code : undefined,
        },
      });
      if ("qr" in result) {
        keepPassword = true;
        setSetup(result);
        setTotpRequired(true);
      } else onLogin(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "TOTP_REQUIRED") {
        keepPassword = true;
        setTotpRequired(true);
        setNotice(failure.message);
      } else {
        if (totpRequired && failure instanceof ApiError && failure.code === "UNAUTHORIZED") {
          keepPassword = true;
          setCode("");
        }
        if (!keepPassword) resetStep();
        setError(errorText(failure));
      }
    } finally {
      if (!keepPassword) setPassword("");
      setBusy(false);
    }
  }

  return (
    <Card aria-labelledby="login-heading" className="w-full max-w-105 md:p-7">
      <form className="flex flex-col gap-4.5" noValidate={totpRequired} onSubmit={login}>
        <div>
          <h2 id="login-heading" className="text-lg font-semibold tracking-tight">
            {setup
              ? "Thiết lập Google Authenticator"
              : totpRequired
                ? "Nhập mã xác thực"
                : "Đăng nhập quản trị"}
          </h2>
          <p className="mt-1 text-muted wrap-anywhere">
            {setup
              ? "Trong ứng dụng, nhấn dấu + rồi chọn Quét mã QR. Mã hết hạn sau 5 phút."
              : totpRequired
                ? `Đang đăng nhập bằng tài khoản ${username}.`
                : "Xem và điều khiển kit thuộc tài khoản của bạn."}
          </p>
        </div>
        {notice && <Alert tone="info">{notice}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        {!totpRequired && (
          <>
            <Field label="Tên đăng nhập">
              {(id) => (
                <Input
                  id={id}
                  readOnly={busy}
                  autoComplete="username"
                  autoCapitalize="none"
                  value={username}
                  required
                  maxLength={64}
                  onChange={(e) => setUsername(e.target.value)}
                />
              )}
            </Field>
            <Field label="Mật khẩu">
              {(id) => (
                <Input
                  id={id}
                  readOnly={busy}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  required
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
          </>
        )}
        {setup && (
          <>
            <img
              width="256"
              height="256"
              src={setup.qr}
              alt="Mã QR thiết lập Google Authenticator"
              className="self-center"
            />
            <details>
              <summary className="flex min-h-11 items-center font-semibold text-ok">
                Không quét được? Nhập khóa thủ công
              </summary>
              <p>Chọn khóa dựa trên thời gian. Giữ kín khóa này.</p>
              <code className="mt-2 block rounded-md border border-line bg-subtle p-2.5 font-mono text-sm break-all">
                {setup.manual}
              </code>
            </details>
          </>
        )}
        {totpRequired && (
          <Field
            label="Mã xác thực"
            hint="Nhập 6 chữ số từ ứng dụng. Nếu vừa dùng mã này, hãy chờ mã mới."
          >
            {(id, hintId) => (
              <Input
                ref={codeRef}
                id={id}
                className="h-14 text-center text-2xl tracking-[0.3em]"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                aria-describedby={hintId}
                aria-invalid={!!error || undefined}
                placeholder="000000"
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            )}
          </Field>
        )}
        <Button type="submit" variant="primary" disabled={busy}>
          {busy
            ? "Đang xác thực…"
            : setup
              ? "Bật 2FA và đăng nhập"
              : totpRequired
                ? "Xác nhận mã"
                : "Đăng nhập"}
        </Button>
        {totpRequired && (
          <Button disabled={busy} onClick={resetStep}>Nhập lại tài khoản</Button>
        )}
      </form>
    </Card>
  );
}
