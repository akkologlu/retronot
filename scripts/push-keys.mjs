// npm run push:keys — makes the keys for notifications, for ONE environment.
// Run it again for the next one: staging and production never share keys.
// It prints secrets and saves nothing. See docs/notifications.md.
import { createHash, randomBytes } from 'node:crypto'
import { generateVAPIDKeys } from 'web-push'

const vapid = generateVAPIDKeys()
const secret = randomBytes(32).toString('base64url')
const hash = createHash('sha256').update(secret).digest('hex')

process.stdout.write(`Environment variables of the application:

VAPID_PUBLIC_KEY=${vapid.publicKey}
VAPID_PRIVATE_KEY=${vapid.privateKey}
VAPID_SUBJECT=https://www.retronot.com
PUSH_SENDER_SECRET=${secret}

SQL for the database of the same environment, after migration 072. It holds
only the hash of the secret. From then on notifications are sent:

INSERT INTO public.push_sender (secret_sha256) VALUES ('${hash}')
ON CONFLICT (only_row) DO UPDATE SET secret_sha256 = EXCLUDED.secret_sha256;
`)
