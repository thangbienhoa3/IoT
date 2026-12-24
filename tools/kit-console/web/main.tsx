import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, errorText } from "./api.js";
import { Dashboard } from "./dashboard.js";
import { Login } from "./login.js";
import type { Session } from "./types.js";
import { Alert, Button, Card, Skeleton } from "./ui.js";

function Console() {
  const [session, setSession] = useState<Session | null>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  const endSession = useCallback(() => {
    setSession((current) => (current === session ? null : current));
  }, [session]);

  useEffect(() => {
    let stopped = false;
    let unauthorized = false;
    setError("");
    void api<Session>("auth/me", () => {
      unauthorized = true;
    })
      .then((value) => {
        if (!stopped) setSession(value);
      })
      .catch((failure) => {
        if (stopped) return;
        setSession(null);
        if (!unauthorized) setError(errorText(failure));
      });
    return () => {
      stopped = true;
    };
  }, [attempt]);

  if (session) return <Dashboard session={session} endSession={endSession} />;

  return (
    <main className="flex min-h-dvh flex-col items-center gap-7 px-4 py-16">
      <h1 className="text-2xl font-bold tracking-tight">Kit Console</h1>
      {error && (
        <div className="w-full max-w-105">
          <Alert
            tone="error"
            action={
              <Button
                onClick={() => {
                  setSession(undefined);
                  setAttempt(attempt + 1);
                }}
              >
                Thử lại
              </Button>
            }
          >
            {error}
          </Alert>
        </div>
      )}
      {session === undefined ? (
        <Card className="w-full max-w-105">
          <Skeleton label="Đang kiểm tra phiên đăng nhập" />
        </Card>
      ) : (
        <Login
          onLogin={(value) => {
            setError("");
            setSession(value);
          }}
        />
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Console />);
