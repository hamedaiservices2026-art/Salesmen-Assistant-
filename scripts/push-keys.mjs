// Prints a new VAPID key pair for web push (plan 4 C3). Put both values in the Vercel project's
// environment (Production) with VAPID_SUBJECT, then redeploy. The private key is shown once, here,
// and is never written to a file by this script. See docs/DEPLOY.md, "Web push".
import webpush from "web-push";

const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log("VAPID_SUBJECT=mailto:<the app's contact address>");
