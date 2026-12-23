import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

function adminApp() {
  if (getApps().length) return getApps()[0];
  const encoded = process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64;
  if (!encoded) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON_BASE64 is not configured");
  const serviceAccount = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  return initializeApp({ credential: cert(serviceAccount) });
}

const escapeHtml = value => String(value == null ? "" : value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return res.status(401).json({ error: "Sign in to the app first." });

  let app, actor;
  try {
    app = adminApp();
    actor = await getAuth(app).verifyIdToken(token);
  } catch (error) {
    return res.status(401).json({ error: "Your session has expired. Sign in again." });
  }

  const name = String(req.body && req.body.name || "").trim();
  const email = String(req.body && req.body.email || "").trim().toLowerCase();
  if (!name || name.length > 120) return res.status(400).json({ error: "Enter a valid full name (maximum 120 characters)." });
  if (!/^[^\s@]+@swanstravel\.com$/.test(email)) return res.status(400).json({ error: "Use a valid @swanstravel.com email address." });

  const db = getFirestore(app);
  const auth = getAuth(app);
  let createdUser = null;
  let profileCreated = false;
  try {
    const actorProfile = await db.collection("appUsers").doc(actor.uid).get();
    const isAdmin = actorProfile.exists && actorProfile.data().role === "Administrator";
    const isOwner = String(actor.email || "").toLowerCase() === "bc@swanstravel.com";
    if (!isAdmin && !isOwner) return res.status(403).json({ error: "You do not have permission to invite users." });

    try {
      await auth.getUserByEmail(email);
      return res.status(409).json({ error: "A sign-in account already exists for this email address." });
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }

    const eventKey = "user-invitation:" + email;
    const actionUrl = "https://accidents.swansapps.co.uk/";
    createdUser = await auth.createUser({ email, displayName: name, emailVerified: false, disabled: false });
    await db.collection("appUsers").doc(createdUser.uid).set({
      id: createdUser.uid, name, email, role: "Administrator", status: "Invite pending",
      online: false, createdBy: actor.uid, createdAt: FieldValue.serverTimestamp()
    });
    profileCreated = true;

    const link = await auth.generatePasswordResetLink(email, { url: actionUrl, handleCodeInApp: false });
    const subject = "Your Swans Travel Accident Management invitation";
    const text = "Hello " + name + ",\n\nYou have been invited to Swans Travel Accident Management. Use the link below to set your password and activate your sign-in:\n\n" + link + "\n\nIf you were not expecting this invitation, please contact Swans Travel.\n\nSwans Travel";
    const html = '<!doctype html><html><body style="margin:0;padding:28px 12px;background:#eef3f1;font-family:Arial,Helvetica,sans-serif;color:#183b35;">'
      + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">'
      + '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#fff;border:1px solid #dce7e4;border-radius:14px;overflow:hidden;">'
      + '<tr><td style="background:#123d38;padding:24px 30px;"><div style="font-size:11px;letter-spacing:2px;color:#a8e6d8;font-weight:bold;">SWANS TRAVEL</div><div style="font-size:22px;color:#fff;font-weight:bold;margin-top:7px;">Accident Management</div></td></tr>'
      + '<tr><td style="padding:30px 32px;"><h1 style="font-size:23px;line-height:1.3;margin:0 0 12px;color:#153d37;">You’re invited, ' + escapeHtml(name) + '</h1>'
      + '<p style="font-size:14px;line-height:1.7;color:#526761;">You’ve been given access to the Swans Travel Accident Management app. Set your password using the secure button below to finish setting up your account.</p>'
      + '<p style="margin:26px 0;"><a href="' + escapeHtml(link) + '" style="display:inline-block;background:#087767;color:#fff;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:8px;">Set up your password</a></p>'
      + '<p style="font-size:12px;line-height:1.7;color:#718079;">If the button doesn’t work, copy this link into your browser:<br><a style="color:#087767;word-break:break-all;" href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p>'
      + '<p style="font-size:12px;line-height:1.7;color:#718079;">If you weren’t expecting this invitation, contact Swans Travel.</p></td></tr>'
      + '<tr><td style="background:#f7faf8;border-top:1px solid #e5eceb;padding:18px 32px;color:#718079;font-size:11px;">Automated invitation from Swans Travel Accident Management.</td></tr>'
      + '</table><div style="padding:14px 8px;color:#98a7a1;font-size:10px;">Swans Travel · Accident Management</div></td></tr></table></body></html>';

    const mailerUrl = process.env.GOOGLE_MAILER_URL;
    const mailerSecret = process.env.GOOGLE_MAILER_SHARED_SECRET;
    if (!mailerUrl || !mailerSecret) throw new Error("The Google mailer is not configured for this Vercel project.");
    const response = await fetch(mailerUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: mailerSecret, to: [email], subject, text, html, eventKey })
    });
    const raw = await response.text();
    let mailResult = {};
    try { mailResult = JSON.parse(raw); } catch (_) {}
    if (!response.ok || !mailResult.ok) {
      throw new Error("The email service rejected the invitation (" + response.status + "): " + String(mailResult.error || raw || "Unknown response").slice(0, 300));
    }

    return res.status(200).json({ ok: true, email, message: "Invitation sent." });
  } catch (error) {
    console.error("User invitation failed", error);
    if (createdUser) {
      try { if (profileCreated) await db.collection("appUsers").doc(createdUser.uid).delete(); } catch (rollbackError) { console.error("Invitation profile rollback failed", rollbackError); }
      try { await auth.deleteUser(createdUser.uid); } catch (rollbackError) { console.error("Invitation auth rollback failed", rollbackError); }
    }
    return res.status(502).json({ error: String(error && error.message || error) });
  }
}
