import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

function adminApp() {
  if (getApps().length) return getApps()[0];
  const encoded = process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64;
  if (!encoded) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON_BASE64 is not configured");
  return initializeApp({ credential: cert(JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))) });
}
const esc = value => String(value == null ? "" : value).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow","POST"); return res.status(405).json({error:"Method not allowed"}); }
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return res.status(401).json({error:"Sign in to the app first."});
  let app, actor;
  try { app = adminApp(); actor = await getAuth(app).verifyIdToken(token); }
  catch (_) { return res.status(401).json({error:"Your session has expired. Sign in again."}); }
  const email = String(req.body && req.body.email || "").trim().toLowerCase();
  const name = String(req.body && req.body.name || "").trim() || "there";
  if (!/^[^\s@]+@swanstravel\.com$/.test(email)) return res.status(400).json({error:"Enter a valid @swanstravel.com email address."});
  const db = getFirestore(app), auth = getAuth(app);
  const profile = await db.collection("appUsers").doc(actor.uid).get();
  if (!(profile.exists && profile.data().role === "Administrator") && String(actor.email || "").toLowerCase() !== "bc@swanstravel.com")
    return res.status(403).json({error:"You do not have permission to send password setup emails."});
  try {
    await auth.getUserByEmail(email);
    const link = await auth.generatePasswordResetLink(email);
    const subject = "Set your Swans Travel Accident Management password";
    const text = "Hello " + name + ",\n\nUse this secure link to choose or reset your password for Swans Travel Accident Management:\n\n" + link + "\n\nIf you did not request this, contact Swans Travel.";
    const html = '<!doctype html><html><body style="margin:0;padding:28px 12px;background:#eef3f1;font-family:Arial,Helvetica,sans-serif;color:#183b35;"><table role="presentation" width="100%"><tr><td align="center"><table role="presentation" width="600" style="max-width:600px;width:100%;background:#fff;border:1px solid #dce7e4;border-radius:14px;overflow:hidden;"><tr><td style="background:#123d38;padding:24px 30px;color:#fff;font-size:22px;font-weight:bold;">Swans Travel · Accident Management</td></tr><tr><td style="padding:30px 32px;"><h1 style="font-size:23px;color:#153d37;">Set your password</h1><p style="font-size:14px;line-height:1.7;color:#526761;">Hello ' + esc(name) + ', use the button below to choose your password and access Accident Management.</p><p style="margin:26px 0;"><a href="' + esc(link) + '" style="display:inline-block;background:#087767;color:#fff;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:8px;">Choose your password</a></p><p style="font-size:12px;line-height:1.7;color:#718079;">If the button does not work, copy this link into your browser:<br><a href="' + esc(link) + '" style="color:#087767;word-break:break-all;">' + esc(link) + '</a></p></td></tr></table></td></tr></table></body></html>';
    const url = process.env.GOOGLE_MAILER_URL, secret = process.env.GOOGLE_MAILER_SHARED_SECRET;
    if (!url || !secret) throw new Error("The Google mailer is not configured for this Vercel project.");
    const response = await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({secret,to:[email],subject,text,html,eventKey:"password-setup:"+email+":"+Date.now()})});
    const raw = await response.text(); let result = {}; try { result = JSON.parse(raw); } catch (_) {}
    if (!response.ok || !result.ok) throw new Error("Email service rejected the message ("+response.status+"): "+String(result.error||raw||"Unknown response").slice(0,300));
    return res.status(200).json({ok:true,email,message:"Password setup email sent."});
  } catch (error) {
    console.error("Password setup email failed",error);
    return res.status(502).json({error:String(error && error.message || error)});
  }
}
