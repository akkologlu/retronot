import * as Sentry from "@sentry/nextjs";
import { sanitizeSentryEvent } from "./src/lib/redact";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: 0.1,
  debug: false,
  replaysOnErrorSampleRate: 1.0,
  replaysSessionSampleRate: 0.05,
  integrations: [
    Sentry.replayIntegration({
      maskAllText: true,
      blockAllMedia: true,
      beforeAddRecordingEvent: sanitizeSentryEvent,
    }),
  ],
  beforeSend: sanitizeSentryEvent,
  beforeSendTransaction: sanitizeSentryEvent,
});

// Replay events carry page URLs and do not pass through beforeSend.
Sentry.addEventProcessor((event) =>
  (event.type as string) === "replay_event" ? sanitizeSentryEvent(event) : event,
);
