import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { createHash } from "node:crypto";

function adminApp() {
  if (getApps().length) return getApps()[0];
  const encoded = process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64;
  if (!encoded) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON_BASE64 is not configured");
  const serviceAccount = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  return initializeApp({ credential: cert(serviceAccount) });
}
function csvEmails(value) {
  return (value || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
}
function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
    return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
  });
}
function brandedHtml(subject, text) {
  const lines = String(text || "").split("\n");
  const details = [];
  const intro = [];
  for (const line of lines) {
    const match = line.match(/^([^:]{2,45}):\s*(.*)$/);
    if (match) details.push('<tr><td style="padding:9px 12px;color:#64748b;font-size:12px;border-bottom:1px solid #e8eef0;width:34%;vertical-align:top;">' + escapeHtml(match[1]) + '</td><td style="padding:9px 12px;color:#163b35;font-size:13px;font-weight:600;border-bottom:1px solid #e8eef0;vertical-align:top;">' + escapeHtml(match[2] || "—") + '</td></tr>');
    else if (line.trim()) intro.push(escapeHtml(line));
  }
  const heading = escapeHtml(subject.replace(/^\[[^\]]+\]\s*/, ""));
  const content = (intro.length ? '<p style="margin:0 0 18px;color:#425b56;font-size:14px;line-height:1.7;">' + intro.join("<br>") + '</p>' : "")
    + (details.length ? '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;background:#ffffff;border:1px solid #e5eceb;border-radius:10px;overflow:hidden;">' + details.join("") + '</table>' : "");
  return '<!doctype html><html><body style="margin:0;padding:0;background:#f1f5f4;font-family:Arial,Helvetica,sans-serif;color:#163b35;">'
    + '<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Swans Travel Accident Management notification</div>'
    + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f4;padding:28px 12px;"><tr><td align="center">'
    + '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #dce7e4;border-radius:14px;overflow:hidden;">'
    + '<tr><td style="background:#123d38;padding:24px 28px;"><div style="font-size:11px;letter-spacing:2px;color:#9ee4d5;font-weight:bold;text-transform:uppercase;">SWANS TRAVEL</div><div style="font-size:23px;line-height:1.3;color:#ffffff;font-weight:bold;margin-top:8px;">Accident Management</div><div style="font-size:12px;color:#d4e8e3;margin-top:6px;">Operational notification</div></td></tr>'
    + '<tr><td style="padding:26px 28px 10px;"><div style="display:inline-block;background:#e2f5ef;color:#087767;border-radius:20px;padding:6px 10px;font-size:11px;font-weight:bold;letter-spacing:.5px;">ACTION / INFORMATION</div><h1 style="font-size:21px;line-height:1.35;margin:15px 0 18px;color:#153d37;">' + heading + '</h1>' + content + '</td></tr>'
    + '<tr><td style="padding:22px 28px 26px;"><div style="border-top:1px solid #e5eceb;padding-top:16px;color:#71817d;font-size:11px;line-height:1.6;">Automated notification from Swans Travel Accident Management.<br>Please open the app to review the case and update any outstanding tasks.<br><span style="color:#9aa8a4;">This is an automated email — please do not reply.</span></div></td></tr>'
    + '</table><div style="padding:14px 8px;color:#9aa8a4;font-size:10px;">Swans Travel · Accident Management</div></td></tr></table></body></html>';
}
async function sendEmail(to, subject, text, eventKey, htmlOverride) {
  const url = process.env.GOOGLE_MAILER_URL;
  const secret = process.env.GOOGLE_MAILER_SHARED_SECRET;
  if (!url) throw new Error("GOOGLE_MAILER_URL is not configured");
  if (!secret) throw new Error("GOOGLE_MAILER_SHARED_SECRET is not configured");
  if (!to || !to.length) throw new Error("No notification recipients are configured");
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret: secret, to: to, subject: subject, text: text, html: htmlOverride || brandedHtml(subject, text), eventKey: eventKey })
  });
  const raw = await response.text();
  let body = {};
  try { body = JSON.parse(raw); } catch (_) {}
  if (!response.ok || !body.ok) {
    throw new Error("Google mailer rejected email (" + response.status + "): " + String(body.error || raw || "Unknown response").slice(0, 500));
  }
  return body.id || (body.duplicate ? "duplicate" : "accepted");
}
async function filterEmailRecipients(db, recipients) {
  const requested = Array.from(new Set((recipients || []).map(function (email) {
    return String(email || "").trim().toLowerCase();
  }).filter(Boolean)));
  if (!requested.length) return [];
  const users = await db.collection("appUsers").get();
  const optedOut = new Set(users.docs.map(function (d) { return d.data(); }).filter(function (u) {
    return u.email && u.emailNotifications === false;
  }).map(function (u) { return String(u.email).trim().toLowerCase(); }));
  return requested.filter(function (email) { return !optedOut.has(email); });
}
async function staffEmails(db) {
  const users = await db.collection("appUsers").get();
  const active = users.docs.map(function (d) { return d.data(); }).filter(function (u) {
    return u.email && u.status !== "Disabled" && u.status !== "Invite pending" && u.emailNotifications !== false;
  }).map(function (u) { return String(u.email).trim().toLowerCase(); });
  return Array.from(new Set(active.concat(csvEmails(process.env.ACCIDENT_ALERT_TO)).filter(Boolean)));
}
async function logAttempt(db, eventKey, details) {
  await db.collection("notificationEvents").doc(eventKey).set({
    ...details, attemptedAt: FieldValue.serverTimestamp(), status: details.status || "attempted"
  }, { merge: true });
}
async function verifyPushActor(req) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) throw new Error("Authentication required");
  return await getAuth(adminApp()).verifyIdToken(token);
}
async function getPushStatus(req, res, db) {
  let actor;
  try { actor = await verifyPushActor(req); } catch (_) { return res.status(401).json({ error: "Valid sign-in required" }); }
  const snap = await db.collection("pushTokens").where("uid", "==", actor.uid).where("enabled", "==", true).get();
  return res.status(200).json({ ok: true, enabled: !snap.empty });
}
async function setPushEnabled(req, res, db, enabled) {
  let actor;
  try { actor = await verifyPushActor(req); } catch (_) { return res.status(401).json({ error: "Valid sign-in required" }); }
  const token = String((req.body || {}).token || "").trim();
  if (token.length < 50 || token.length > 8192) return res.status(400).json({ error: "Invalid device token" });
  const tokenId = createHash("sha256").update(token).digest("hex");
  const ref = db.collection("pushTokens").doc(tokenId);
  const snap = await ref.get();
  if (!snap.exists || snap.data().uid !== actor.uid) return res.status(404).json({ error: "This device is not registered to your account." });
  await ref.set({ enabled: enabled, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return res.status(200).json({ ok: true, enabled: enabled });
}
async function registerPushToken(req, res, db) {
  let actor;
  try { actor = await verifyPushActor(req); }
  catch (_) { return res.status(401).json({ error: "Valid sign-in required" }); }
  const token = String((req.body || {}).token || "").trim();
  if (token.length < 50 || token.length > 8192) return res.status(400).json({ error: "Invalid device token" });
  const tokenId = createHash("sha256").update(token).digest("hex");
  await db.collection("pushTokens").doc(tokenId).set({
    uid: actor.uid, email: String(actor.email || "").toLowerCase(), token,
    platform: "web", enabled: true, updatedAt: FieldValue.serverTimestamp(),
    createdAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return res.status(200).json({ ok: true, registered: true });
}
async function sendPushTest(req, res, db) {
  let actor;
  try { actor = await verifyPushActor(req); }
  catch (_) { return res.status(401).json({ error: "Valid sign-in required" }); }
  const snap = await db.collection("pushTokens").where("uid", "==", actor.uid).where("enabled", "==", true).get();
  if (snap.empty) return res.status(404).json({ error: "No registered device found. Enable notifications first." });
  const results = await Promise.all(snap.docs.map(async d => {
    try {
      await getMessaging(adminApp()).send({ token: d.data().token, notification: { title: "Swans Accident Management", body: "Push notifications are working on this device." }, webpush: { fcmOptions: { link: "https://accidents.swansapps.co.uk/" } } });
      return true;
    } catch (error) {
      if (["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(error.code)) await d.ref.delete();
      throw error;
    }
  }));
  return res.status(200).json({ ok: true, sent: results.filter(Boolean).length });
}
async function sendPushToEmails(db, recipients, title, body, caseId, eventType) {
  const emails = Array.from(new Set((recipients || []).map(x => String(x || "").trim().toLowerCase()).filter(Boolean)));
  const users = await db.collection("appUsers").get();
  const uids = new Set(users.docs.filter(d => emails.includes(String(d.data().email || "").trim().toLowerCase()) && d.data().status !== "Disabled").map(d => d.id));
  const tokens = await db.collection("pushTokens").where("enabled", "==", true).get();
  // New-accident alerts are operational broadcasts to every enabled staff
  // device. Do not silently drop a phone because its Firebase Auth email and
  // appUsers email differ or an old profile has not been normalised.
  const broadcastToEnabledDevices = eventType === "new_accident";
  const targets = tokens.docs.filter(d => {
    if (broadcastToEnabledDevices) return true;
    const deviceEmail = String(d.data().email || "").trim().toLowerCase();
    const deviceUid = String(d.data().uid || "");
    return emails.includes(deviceEmail) || uids.has(deviceUid);
  });
  const result = { recipients: emails, enabledDevices: tokens.size, matchedDevices: targets.length, sent: 0, failed: 0, errors: [] };
  if (!targets.length) {
    console.warn("Push delivery found no matching enabled device", { recipientCount: emails.length, enabledDevices: tokens.size });
    return result;
  }
  await Promise.all(targets.map(async d => {
    try {
      await getMessaging(adminApp()).send({
        token: d.data().token,
        notification: { title, body },
        webpush: {
          headers: { Urgency: "high" },
          notification: { title, body, icon: "/Swans%20AMS.png", badge: "/Swans%20AMS.png", tag: "swans-" + String(eventType || "update") + "-" + String(caseId || "update") + "-" + Date.now() },
          data: { url: "https://accidents.swansapps.co.uk/accidents/" + encodeURIComponent(caseId || ""), caseId: String(caseId || ""), eventType: String(eventType || "update") },
          fcmOptions: { link: "https://accidents.swansapps.co.uk/accidents/" + encodeURIComponent(caseId || "") }
        }
      });
      result.sent++;
    } catch (error) {
      result.failed++;
      result.errors.push(String(error.code || error.message || error));
      console.error("Push notification send failed", { code: error.code, message: error.message });
      if (["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(error.code)) await d.ref.delete();
    }
  }));
  return result;
}
async function notifyEvent(req, res, db) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return res.status(401).json({ error: "Authentication required" });
  let actor;
  try { actor = await getAuth(adminApp()).verifyIdToken(token); }
  catch (_) { return res.status(401).json({ error: "Invalid authentication token" }); }
  const input = req.body || {};
  if (input.action === "push_status") return await getPushStatus(req, res, db);
  if (input.action === "disable_push") return await setPushEnabled(req, res, db, false);
  if (input.action === "register_push") return await registerPushToken(req, res, db);
  if (input.action === "test_push") return await sendPushTest(req, res, db);
  const eventType = input.type;
  const caseId = String(input.caseId || "");
  const eventKey = String(input.eventKey || "");
  if (!caseId || !eventKey || !["new_accident", "task_assigned", "fnol_acknowledged", "driver_insurance_form"].includes(eventType)) {
    return res.status(400).json({ error: "Invalid notification event" });
  }
  const eventRef = db.collection("notificationEvents").doc(eventKey);
  const prior = await eventRef.get();
  const priorData = prior.exists ? prior.data() : {};
  if (priorData.status === "sent" && (eventType !== "new_accident" || Number(priorData.push && priorData.push.sent) > 0)) {
    return res.status(200).json({ ok: true, duplicate: true, push: priorData.push || null });
  }
  const caseSnap = await db.collection("accidentCases").doc(caseId).get();
  if (!caseSnap.exists) return res.status(404).json({ error: "Accident case not found" });
  const accident = caseSnap.data();
  let to = [];
  let subject = "";
  let message = "";
  if (eventType === "new_accident") {
    to = await staffEmails(db);
    subject = "New accident recorded: " + (accident.ref || caseId);
    message = "A new accident has been recorded.\n\nReference: " + (accident.ref || caseId) + "\nDate: " + (accident.date || "Not recorded") + "\nDriver: " + (accident.driver || "Not recorded") + "\nVehicle: " + (accident.vehicle || "Not recorded") + "\nLocation: " + (accident.location || "Not recorded") + "\nSeverity: " + (accident.severity || "Not recorded") + "\nRecorded by: " + (actor.email || actor.uid);
  } else if (eventType === "fnol_acknowledged") {
    to = csvEmails(process.env.FNOL_ALERT_TO || process.env.ACCIDENT_ALERT_TO);
    subject = "FNOL acknowledged: " + (accident.ref || caseId);
    message = "FNOL has been acknowledged for accident " + (accident.ref || caseId) + ".\nDriver: " + (accident.driver || "Not recorded") + "\nAcknowledged by: " + (accident.fnolAcknowledgedBy || actor.email || actor.uid) + "\nReference: " + (accident.fnolReference || "Not recorded");
  } else if (eventType === "task_assigned") {
    const taskId = String(input.taskId || "");
    const tasks = Array.isArray(accident.tasks) ? accident.tasks : [];
    const task = tasks.find(function (t) { return String(t.id) === taskId; }) || { id: taskId, title: String(input.taskTitle || "Accident task"), assignee: String(input.assignee || "") };
    const assignee = String(input.assignee || task.assignee || "").trim();
    if (!assignee || /unassigned/i.test(assignee)) return res.status(400).json({ error: "Task has no assigned person" });
    const key = assignee.toLowerCase();
    const aliases = {
      "clt": { name: "Coral Tilson", email: "clt@swanstravel.com" },
      "coral": { name: "Coral Tilson", email: "clt@swanstravel.com" },
      "coral tilson": { name: "Coral Tilson", email: "clt@swanstravel.com" },
      "pww": { name: "Peter Weston", email: "pww@swanstravel.com" },
      "peter": { name: "Peter Weston", email: "pww@swanstravel.com" },
      "peter weston": { name: "Peter Weston", email: "pww@swanstravel.com" },
      "barry": { name: "Barry Conley", email: "bc@swanstravel.com" },
      "barry conley": { name: "Barry Conley", email: "bc@swanstravel.com" },
      "bc@swanstravel.com": { name: "Barry Conley", email: "bc@swanstravel.com" },
      "stephen horlock": { name: "Stephen Horlock", email: "swh@swanstravel.com" },
      "swh": { name: "Stephen Horlock", email: "swh@swanstravel.com" },
      "swh@swanstravel.com": { name: "Stephen Horlock", email: "swh@swanstravel.com" }
    };
    let recipient = aliases[key] || null;
    if (!recipient && key.includes("@")) {
      recipient = { name: assignee, email: key };
    }
    if (!recipient) {
      const users = await db.collection("appUsers").get();
      const match = users.docs.map(function (d) { return d.data(); }).find(function (u) {
        const name = String(u.name || "").trim().toLowerCase();
        const email = String(u.email || "").trim().toLowerCase();
        return name === key || email === key || email.split("@")[0] === key;
      });
      if (match && match.email) recipient = { name: match.name || assignee, email: String(match.email).trim().toLowerCase() };
    }
    if (!recipient || !recipient.email) return res.status(400).json({ error: "Could not find an email address for task assignee: " + assignee });
    to = [recipient.email];
    subject = "Task assigned to you: " + (task.title || "Accident task") + " — " + (accident.ref || caseId);
    message = "Hello " + recipient.name + ",\n\nA task has been assigned to you in Swans Travel Accident Management.\n\nAccident reference: " + (accident.ref || caseId) + "\nDriver: " + (accident.driver || "Not recorded") + "\nVehicle: " + (accident.vehicle || "Not recorded") + "\nIncident date: " + (accident.date || "Not recorded") + "\nTask: " + (task.title || "Accident task") + "\nAssigned by: " + (actor.email || actor.uid) + "\n\nPlease open the Accident Management app and complete the task when appropriate.";
  } else if (eventType === "driver_insurance_form") {
    const formUrl = String(process.env.INSURANCE_FORM_URL || "").trim();
    if (!formUrl || !/^https:\/\//i.test(formUrl)) return res.status(503).json({ error: "Adobe insurance form link is not configured" });
    const driverId = String(input.driverId || accident.driverId || "");
    let driver = null;
    if (driverId) {
      const driverSnap = await db.collection("drivers").doc(driverId).get();
      if (driverSnap.exists) driver = driverSnap.data();
    }
    if (!driver) {
      const driverSnap = await db.collection("drivers").where("name", "==", accident.driver).limit(1).get();
      if (!driverSnap.empty) driver = driverSnap.docs[0].data();
    }
    // Prefer the saved driver email. The UI only sends recipientEmail when the
    // profile has no email, allowing one-off delivery without editing records.
    const driverEmail = String(driver && driver.email || input.recipientEmail || "").trim().toLowerCase();
    if (!driverEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(driverEmail)) {
      return res.status(400).json({ error: "This driver has no valid email address. Add it in Register > Drivers or enter an email address when prompted." });
    }
    to = [driverEmail];
    subject = "Action required: complete your insurance form — " + (accident.ref || caseId);
    message = "Hello " + (driver.name || accident.driver || "there") + ",\n\nPlease complete the Swans Travel insurance paperwork for the incident recorded below.\n\nOpen your Adobe form using the link provided, complete all required fields accurately, check your answers, and submit the form when finished. Please contact the office if you have difficulty accessing or completing it.\n\nAdobe insurance form: " + formUrl + "\n\nAccident reference: " + (accident.ref || caseId) + "\nIncident date: " + (accident.date || "Not recorded") + "\nVehicle: " + (accident.vehicle || "Not recorded") + "\n\nThank you,\nSwans Travel";
    const safe = function (v) { return String(v == null ? "" : v).replace(/[&<>"]/g, function (ch) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]; }); };
    const html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#eef3f1;font-family:Arial,Helvetica,sans-serif;color:#183b35;">'
      + '<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Action required: complete your Swans Travel insurance form for accident ' + safe(accident.ref || caseId) + '.</div>'
      + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef3f1;padding:28px 12px;"><tr><td align="center">'
      + '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #dce7e4;border-radius:16px;overflow:hidden;">'
      + '<tr><td style="background:#123d38;padding:24px 30px;"><div style="font-size:11px;letter-spacing:2px;color:#a8e6d8;font-weight:bold;">SWANS TRAVEL</div><div style="font-size:22px;line-height:1.3;color:#ffffff;font-weight:bold;margin-top:7px;">Accident Management</div></td></tr>'
      + '<tr><td style="padding:30px 32px 12px;"><div style="display:inline-block;background:#e5f5ef;color:#087767;border-radius:20px;padding:7px 11px;font-size:10px;font-weight:bold;letter-spacing:.7px;">DRIVER ACTION REQUIRED</div><h1 style="font-size:25px;line-height:1.25;margin:16px 0 14px;color:#153d37;">Complete your insurance form</h1><p style="font-size:15px;line-height:1.7;margin:0 0 12px;color:#294a43;">Hello ' + safe(driver.name || accident.driver || "Driver") + ',</p><p style="font-size:14px;line-height:1.75;margin:0;color:#526761;">Please complete the online insurance form for the incident below. Review your answers carefully before you submit it.</p></td></tr>'
      + '<tr><td style="padding:18px 32px 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f8f7;border:1px solid #e2ebe7;border-radius:12px;"><tr><td style="padding:16px 18px;border-bottom:1px solid #e2ebe7;color:#718079;font-size:12px;width:38%;">Accident reference</td><td style="padding:16px 18px;border-bottom:1px solid #e2ebe7;color:#183b35;font-size:13px;font-weight:bold;">' + safe(accident.ref || caseId) + '</td></tr><tr><td style="padding:13px 18px;border-bottom:1px solid #e2ebe7;color:#718079;font-size:12px;">Incident date</td><td style="padding:13px 18px;border-bottom:1px solid #e2ebe7;color:#183b35;font-size:13px;font-weight:bold;">' + safe(accident.date || "Not recorded") + '</td></tr><tr><td style="padding:13px 18px;color:#718079;font-size:12px;">Vehicle</td><td style="padding:13px 18px;color:#183b35;font-size:13px;font-weight:bold;">' + safe(accident.vehicle || "Not recorded") + '</td></tr></table></td></tr>'
      + '<tr><td style="padding:22px 32px 8px;"><h2 style="font-size:15px;margin:0 0 13px;color:#183b35;">What you need to do</h2><table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="width:30px;vertical-align:top;padding:0 0 10px;"><span style="display:inline-block;width:22px;height:22px;line-height:22px;text-align:center;border-radius:50%;background:#e5f5ef;color:#087767;font-size:11px;font-weight:bold;">1</span></td><td style="padding:2px 0 10px;color:#526761;font-size:13px;line-height:1.6;">Open the secure form using the button below.</td></tr><tr><td style="width:30px;vertical-align:top;padding:0 0 10px;"><span style="display:inline-block;width:22px;height:22px;line-height:22px;text-align:center;border-radius:50%;background:#e5f5ef;color:#087767;font-size:11px;font-weight:bold;">2</span></td><td style="padding:2px 0 10px;color:#526761;font-size:13px;line-height:1.6;">Complete each required section accurately.</td></tr><tr><td style="width:30px;vertical-align:top;"><span style="display:inline-block;width:22px;height:22px;line-height:22px;text-align:center;border-radius:50%;background:#e5f5ef;color:#087767;font-size:11px;font-weight:bold;">3</span></td><td style="padding:2px 0 0;color:#526761;font-size:13px;line-height:1.6;">Check your answers, then submit the form.</td></tr></table></td></tr>'
      + '<tr><td align="center" style="padding:24px 32px 12px;"><a href="' + safe(formUrl) + '" style="display:inline-block;background:#087767;border-radius:9px;padding:15px 28px;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold;">Open insurance form</a></td></tr>'
      + '<tr><td style="padding:8px 32px 26px;text-align:center;"><p style="font-size:11px;line-height:1.65;color:#718079;margin:0;">If the button does not open, copy this address into your browser:<br><a href="' + safe(formUrl) + '" style="color:#087767;word-break:break-all;">' + safe(formUrl) + '</a></p><p style="font-size:12px;line-height:1.65;color:#526761;margin:16px 0 0;">If you have difficulty accessing or completing the form, contact the Swans Travel office.</p></td></tr>'
      + '<tr><td style="background:#f7faf8;border-top:1px solid #e5eceb;padding:18px 32px;color:#718079;font-size:11px;line-height:1.6;">Automated email from Swans Travel Accident Management.<br>Please do not forward the form link. This mailbox is not monitored for replies.</td></tr>'
      + '</table><div style="padding:14px 8px;color:#98a7a1;font-size:10px;">Swans Travel - Accident Management</div></td></tr></table></body></html>';
    input._driverEmailHtml = html;
  } else {
    const taskId = String(input.taskId || "");
    const task = (accident.tasks || []).find(function (t) { return t.id === taskId; });
    if (!task) return res.status(404).json({ error: "Assigned task not found" });
    const assignee = String(task.assignee || "");
    if (!assignee || /unassigned/i.test(assignee)) return res.status(200).json({ ok: true, skipped: "Task is unassigned" });
    const assigneeKey = assignee.trim().toLowerCase().replace(/\s+/g, " ");
    const knownRecipients = {
      "stephen horlock": "swh@swanstravel.com",
      "swh": "swh@swanstravel.com",
      "swh@swanstravel.com": "swh@swanstravel.com",
      "coral tilson": "clt@swanstravel.com",
      "clt": "clt@swanstravel.com",
      "peter weston": "pww@swanstravel.com",
      "pww": "pww@swanstravel.com",
      "barry conley": "bc@swanstravel.com",
      "barry": "bc@swanstravel.com"
    };
    if (knownRecipients[assigneeKey]) {
      to = [knownRecipients[assigneeKey]];
    } else {
      const users = await db.collection("appUsers").get();
      const matched = users.docs.map(function (d) { return ({ id: d.id, ...d.data() }); }).find(function (u) {
        const candidates = [u.name, u.displayName, u.fullName, u.email, u.id]
          .map(function (v) { return String(v || "").trim().toLowerCase().replace(/\s+/g, " "); });
        return candidates.includes(assigneeKey) && u.email;
      });
      if (matched && matched.email) to = [String(matched.email).trim().toLowerCase()];
    }
    if (!to.length && /insurance|claims/i.test(assignee)) to = csvEmails(process.env.FNOL_ALERT_TO);
    if (!to.length) to = csvEmails(process.env.ACCIDENT_ALERT_TO);
    subject = "Accident task assigned to " + assignee + ": " + (accident.ref || caseId);
    message = "An accident management task has been assigned.\n\nAccident: " + (accident.ref || caseId) + "\nTask: " + (task.title || task.type || "Task") + "\nAssigned to: " + assignee + "\nStatus: " + (task.status || "Pending") + "\nDue: " + (task.dueAt || "Not specified") + "\nAssigned by: " + (actor.email || actor.uid);
  }
  let pushResult = priorData.push || { recipients: to, enabledDevices: 0, matchedDevices: 0, sent: 0, failed: 0, errors: [] };
  let emailSent = false;
  let providerId = null;
  let emailError = null;
  await logAttempt(db, eventKey, { type: eventType, caseId: caseId, actor: actor.uid, recipients: to, status: "attempted" });

  // Push delivery must never depend on the email provider. In particular, a mailer
  // outage must not suppress an urgent new-accident alert to a registered phone.
  if (!(Number(pushResult.sent) > 0)) {
    try {
      const ref = accident.ref || caseId;
      const taskTitle = String(input.taskTitle || "Accident task");
      const pushBody = eventType === "new_accident"
        ? "New accident logged: " + ref + " · " + (accident.driver || "Driver not recorded") + " · " + (accident.vehicle || "Vehicle not recorded")
        : eventType === "task_assigned"
          ? "Task allocated: " + taskTitle + " · " + ref + " · " + (accident.driver || "Driver not recorded")
          : eventType === "fnol_acknowledged"
            ? "FNOL acknowledged: " + ref + " · " + (accident.driver || "Driver not recorded")
            : "Insurance form required: " + ref + " · " + (accident.driver || "Driver not recorded");
      pushResult = await sendPushToEmails(db, to, subject, pushBody, caseId, eventType);
    } catch (pushError) {
      console.error("Push notification fan-out failed", pushError);
      pushResult.failed = Number(pushResult.failed || 0) + 1;
      pushResult.errors = (pushResult.errors || []).concat(String(pushError.message || pushError));
    }
  } else {
    console.info("Push already delivered for notification event, not sending a duplicate", { eventKey, sent: pushResult.sent });
  }

  // Email preferences are applied independently of push delivery.
  const emailTo = await filterEmailRecipients(db, to);
  let emailSkipped = emailTo.length === 0;
  if (priorData.emailStatus === "sent" || (priorData.status === "sent" && priorData.providerId)) {
    emailSent = true;
    providerId = priorData.providerId || "previously_sent";
    emailSkipped = false;
  } else if (emailSkipped) {
    emailSent = true;
    providerId = null;
  } else try {
    providerId = await sendEmail(emailTo, subject, message, eventKey, input._driverEmailHtml);
    emailSent = true;
  } catch (error) {
    emailError = String(error.message || error);
    emailSent = false;
    console.error("Notification email delivery failed independently of push", { eventKey, eventType, error: emailError });
  }

  const pushSent = Number(pushResult.sent || 0) > 0;
  const pushStatus = pushSent ? "sent" : Number(pushResult.matchedDevices || 0) === 0 ? "no_matching_devices" : "failed";
  const eventStatus = emailSent ? "sent" : "failed";
  await eventRef.set({
    type: eventType, caseId: caseId, actor: actor.uid, recipients: to, subject: subject,
    status: eventStatus, emailStatus: emailSkipped ? "skipped" : emailSent ? "sent" : "failed", emailRecipients: emailTo, emailError: emailError,
    providerId: providerId, push: pushResult, pushStatus: pushStatus,
    sentAt: emailSent ? FieldValue.serverTimestamp() : null,
    failedAt: emailSent ? null : FieldValue.serverTimestamp()
  }, { merge: true });

  return res.status(200).json({
    ok: true, sent: emailSent, emailSent: emailSent, emailError: emailError,
    push: { status: pushStatus, enabledDevices: pushResult.enabledDevices, matchedDevices: pushResult.matchedDevices, sent: pushResult.sent, failed: pushResult.failed, errors: pushResult.errors }
  });
}
async function checkDeadlines(res, db) {
  const cases = await db.collection("accidentCases").get();
  const everyone = await staffEmails(db);
  let checked = 0, sent = 0, failed = 0;
  const now = Date.now();
  async function sendDeadlineNotice({ eventKey, kind, caseId, subject, message, taskId }) {
    checked++;
    const eventRef = db.collection("notificationEvents").doc(eventKey);
    const existing = await eventRef.get();
    if (existing.exists && existing.data().status === "sent") return;
    const recipients = everyone;
    try {
      await logAttempt(db, eventKey, { type: kind, caseId, taskId: taskId || null, recipients, status: "attempted" });
      const emailRecipients = await filterEmailRecipients(db, recipients);
      const providerId = emailRecipients.length ? await sendEmail(emailRecipients, subject, message, eventKey) : null;
      try { await sendPushToEmails(db, recipients, subject, message.replace(/\\s+/g, " ").slice(0, 170), caseId, kind); }
      catch (pushError) { console.error("Deadline push notification failed", pushError); }
      await eventRef.set({ type: kind, caseId, taskId: taskId || null, recipients, emailRecipients, emailStatus: emailRecipients.length ? "sent" : "skipped", subject, status: "sent", providerId, sentAt: FieldValue.serverTimestamp() }, { merge: true });
      sent++;
    } catch (error) {
      await eventRef.set({ type: kind, caseId, taskId: taskId || null, recipients, status: "failed", error: String(error.message || error), failedAt: FieldValue.serverTimestamp() }, { merge: true });
      failed++;
    }
  }
  for (const docSnap of cases.docs) {
    const accident = docSnap.data();
    if (accident.status === "Closed" || accident.incidentKind === "Near miss") continue;
    const caseId = docSnap.id;
    const ref = accident.ref || caseId;
    const incidentTime = accident.date ? Date.parse(String(accident.date) + "T" + String(accident.time || "00:00") + ":00") : NaN;
    const ageMs = Number.isFinite(incidentTime) ? now - incidentTime : NaN;
    const ageHours = Number.isFinite(ageMs) ? ageMs / 3600000 : NaN;
    if (Number.isFinite(ageMs) && ageMs >= 0) {
      const fnolNotRequired = accident.fnol === "Not required";
      const fnolDone = !!accident.fnolAcknowledgedAt;
      if (!fnolNotRequired && !fnolDone && ageMs >= 45 * 60000 && ageMs < 60 * 60000) {
        await sendDeadlineNotice({
          eventKey: "timer_fnol_approaching:" + caseId, kind: "timer_fnol_approaching", caseId,
          subject: "FNOL deadline approaching: " + ref,
          message: "The one-hour FNOL deadline is approaching.\n\nAccident: " + ref + "\nDriver: " + (accident.driver || "Not recorded") + "\nVehicle: " + (accident.vehicle || "Not recorded") + "\nIncident time: " + (accident.date || "") + " " + (accident.time || "") + "\nTime elapsed: " + Math.floor(ageMs / 60000) + " minutes\n\nPlease ensure the insurer has been notified and record the FNOL acknowledgement in the app."
        });
      }
      if (!fnolNotRequired && !fnolDone && ageMs >= 60 * 60000) {
        await sendDeadlineNotice({
          eventKey: "timer_fnol_overdue:" + caseId, kind: "timer_fnol_overdue", caseId,
          subject: "OVERDUE: one-hour FNOL deadline missed: " + ref,
          message: "The one-hour FNOL deadline has passed and the app does not show an acknowledgement.\n\nAccident: " + ref + "\nDriver: " + (accident.driver || "Not recorded") + "\nVehicle: " + (accident.vehicle || "Not recorded") + "\nIncident time: " + (accident.date || "") + " " + (accident.time || "") + "\nTime elapsed: " + Math.floor(ageMs / 60000) + " minutes\n\nPlease notify the insurer if this has not already been done, then record the acknowledgement in the app."
        });
      }
      if (ageHours >= 60 && ageHours < 72) {
        await sendDeadlineNotice({
          eventKey: "timer_72h_approaching:" + caseId, kind: "timer_72h_approaching", caseId,
          subject: "12 hours remaining on 72-hour accident deadline: " + ref,
          message: "The 72-hour internal accident management deadline is approaching.\n\nAccident: " + ref + "\nDriver: " + (accident.driver || "Not recorded") + "\nVehicle: " + (accident.vehicle || "Not recorded") + "\nIncident time: " + (accident.date || "") + " " + (accident.time || "") + "\nTime elapsed: " + Math.floor(ageHours) + " hours\n\nPlease check that the accident report, driver interview and management decision are completed before the 72-hour deadline."
        });
      }
      if (ageHours >= 72) {
        await sendDeadlineNotice({
          eventKey: "timer_72h_overdue:" + caseId, kind: "timer_72h_overdue", caseId,
          subject: "OVERDUE: 72-hour accident management deadline: " + ref,
          message: "The 72-hour internal accident management deadline has passed and the case remains open.\n\nAccident: " + ref + "\nDriver: " + (accident.driver || "Not recorded") + "\nVehicle: " + (accident.vehicle || "Not recorded") + "\nIncident time: " + (accident.date || "") + " " + (accident.time || "") + "\nTime elapsed: " + Math.floor(ageHours) + " hours\n\nPlease review outstanding report, driver interview and management decision steps, and close the internal case when all required actions are complete."
        });
      }
    }
    for (const task of (accident.tasks || [])) {
      if (!task || task.status === "Completed" || task.status === "Not required") continue;
      const dueMs = task.dueAt ? Date.parse(task.dueAt) : NaN;
      const dueSoon = Number.isFinite(dueMs) && dueMs > now && dueMs - now <= 2 * 3600000;
      const overdue = Number.isFinite(dueMs) && dueMs <= now;
      const unacknowledged = task.status === "Pending" && dueSoon;
      if (!dueSoon && !overdue) continue;
      const kind = overdue ? "task_overdue" : unacknowledged ? "task_unacknowledged_due_soon" : "task_due_soon";
      const eventKey = kind + ":" + caseId + ":" + task.id;
      const eventRef = db.collection("notificationEvents").doc(eventKey);
      const existing = await eventRef.get();
      if (existing.exists && existing.data().status === "sent") continue;
      const assignee = String(task.assignee || "");
      const users = await db.collection("appUsers").get();
      const assignedTo = users.docs.map(function (d) { return d.data(); }).filter(function (u) {
        return String(u.name || "").trim().toLowerCase() === assignee.trim().toLowerCase() && u.email && u.status !== "Disabled";
      }).map(function (u) { return String(u.email).trim().toLowerCase(); });
      const recipients = Array.from(new Set(everyone.concat(assignedTo)));
      const emailRecipients = await filterEmailRecipients(db, recipients);
      const subject = overdue ? "OVERDUE accident task: " + ref
        : unacknowledged ? "ACTION REQUIRED — unacknowledged task due soon: " + ref
        : "Accident task deadline approaching: " + ref;
      const message = "An accident management task needs attention.\n\nAccident: " + ref
        + "\nDriver: " + (accident.driver || "Not recorded")
        + "\nTask: " + (task.title || task.type || "Task")
        + "\nAssigned to: " + (assignee || "Unassigned")
        + "\nDue: " + (task.dueAt || "Not specified")
        + "\nStatus: " + (task.status || "Pending")
        + "\nAlert: " + (overdue ? "The deadline has passed." : unacknowledged ? "The task is still Pending and is due within two hours." : "The task deadline is within the next two hours.")
        + "\nPlease update the task or close the case once all required work is complete.";
      try {
        await logAttempt(db, eventKey, { type: kind, caseId, taskId: task.id, recipients, status: "attempted" });
        const providerId = emailRecipients.length ? await sendEmail(emailRecipients, subject, message, eventKey) : null;
        await eventRef.set({ type: kind, caseId, taskId: task.id, recipients, emailRecipients, emailStatus: emailRecipients.length ? "sent" : "skipped", subject, status: "sent", providerId, sentAt: FieldValue.serverTimestamp() }, { merge: true });
        sent++;
      } catch (error) {
        await eventRef.set({ type: kind, caseId, taskId: task.id, recipients, status: "failed", error: String(error.message || error), failedAt: FieldValue.serverTimestamp() }, { merge: true });
        failed++;
      }
    }
  }
  return res.status(200).json({ ok: true, checked, sent, failed });
}
export default async function handler(req, res) {
  try {
    const db = getFirestore(adminApp());
    if (req.method === "POST") return await notifyEvent(req, res, db);
    if (req.method === "GET") {
      const supplied = req.headers.authorization || "";
      const allowedSecrets = [process.env.CRON_SECRET, process.env.GOOGLE_MAILER_SHARED_SECRET].filter(Boolean).map(function (s) { return "Bearer " + s; });
      if (!allowedSecrets.includes(supplied)) return res.status(401).json({ error: "Unauthorized" });
      if (req.query && req.query.health === "1") {
        return res.status(200).json({ ok: true, mode: "health", message: "Notification endpoint and authentication are working. No emails were sent." });
      }
      return await checkDeadlines(res, db);
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    return res.status(500).json({ error: "Notification service unavailable", detail: String(error.message || error) });
  }
}
