// How a magic link reaches its owner. `log` prints it (development); `resend`
// posts it to api.resend.com. Neither ever sees a token in the server log.

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailTransport {
  readonly kind: "log" | "resend" | "test";
  send(mail: Mail): Promise<void>;
}

/** `anna@example.se` -> `a***@example.se`; never log an address in full. */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "***";
  return `${email[0]}***@${email.slice(at + 1)}`;
}

/** The link goes to the server log, nowhere else. */
export function logTransport(log: (line: string) => void): MailTransport {
  return {
    kind: "log",
    async send(mail) {
      log(`[mail] to ${maskEmail(mail.to)}: ${mail.subject}\n${mail.text}`);
    },
  };
}

export interface ResendOptions {
  apiKey: string;
  from: string;
  fetchImpl?: typeof fetch;
}

/** https://resend.com/docs/api-reference/emails/send-email */
export function resendTransport(o: ResendOptions): MailTransport {
  const doFetch = o.fetchImpl ?? fetch;
  return {
    kind: "resend",
    async send(mail) {
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${o.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: o.from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
      });
      if (!res.ok) throw new Error(`resend ${res.status}`);
    },
  };
}

/**
 * `MAIL_TRANSPORT=resend` (or a `RESEND_API_KEY` with the variable unset) posts
 * real mail; anything else logs. The second value says whether links may be
 * handed back to the browser: only for the log transport outside production.
 */
export function mailFromEnv(env: NodeJS.ProcessEnv, log: (line: string) => void): { mail: MailTransport; devLinks: boolean } {
  const chosen = env.MAIL_TRANSPORT ?? (env.RESEND_API_KEY ? "resend" : "log");
  if (chosen === "resend") {
    if (!env.RESEND_API_KEY) throw new Error("MAIL_TRANSPORT=resend needs RESEND_API_KEY");
    return { mail: resendTransport({ apiKey: env.RESEND_API_KEY, from: env.MAIL_FROM ?? "Gamla Stan <no-reply@gamlastan.local>" }), devLinks: false };
  }
  return { mail: logTransport(log), devLinks: env.MAIL_TRANSPORT === "log" || env.NODE_ENV !== "production" };
}
