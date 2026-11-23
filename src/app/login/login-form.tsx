"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loginAction, verify2faAction } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, undefined);
  const [state2, action2, pending2] = useActionState(verify2faAction, undefined);
  const challengeToken = state2 ? state2.challengeToken : state?.challengeToken;

  if (challengeToken) {
    return (
      <Card>
        <CardContent>
          <form action={action2} className="space-y-4">
            <input type="hidden" name="challengeToken" value={challengeToken} />
            <div className="space-y-2">
              <Label htmlFor="code">Authentication code</Label>
              <Input
                id="code"
                name="code"
                inputMode="text"
                autoComplete="one-time-code"
                placeholder="123456 or a recovery code"
                required
                autoFocus
              />
              <p className="text-xs text-muted-foreground">
                Open your authenticator app, or paste one of your recovery codes.
              </p>
            </div>
            {state2?.error ? (
              <p role="alert" className="text-sm text-destructive">
                {state2.error}
              </p>
            ) : null}
            <Button type="submit" className="w-full" disabled={pending2}>
              {pending2 ? "Checking..." : "Verify"}
            </Button>
          </form>
        </CardContent>
      </Card>
    );
  }

  const error = state2?.error ?? state?.error;
  return (
    <Card>
      <CardContent>
        <form action={action} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" autoComplete="email" required autoFocus />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "Signing in..." : "Sign in"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
