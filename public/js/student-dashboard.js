import { auth, db } from "/js/firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";

const $ = id => document.getElementById(id);
const setText = (id, value) => { $(id).textContent = value; };

function dateOf(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (typeof value === "object" && typeof value.seconds === "number") return new Date(value.seconds * 1000);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}
function dateLabel(value) {
  const d = dateOf(value);
  return d ? d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Not recorded";
}
function appendText(parent, tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = String(text ?? "");
  if (className) node.className = className;
  parent.appendChild(node);
  return node;
}
function showError(message) {
  $("loading").hidden = true;
  $("error").hidden = false;
  $("error").textContent = message;
}
async function showActiveCourseCards(profile) {
  const root = $("active-course-cards");
  root.replaceChildren();

  const enrolled = [...new Set(
    Array.isArray(profile.purchasedCourses) ? profile.purchasedCourses : []
  )];
  const now = Date.now();
  // No valid future expiration means the course is not shown here.
  const active = enrolled.map(id => ({
    id,
    expiry: dateOf(profile.courseExpirations?.[id])
  })).filter(course => course.expiry && course.expiry.getTime() > now);

  if (!active.length) {
    appendText(root, "p", "No active courses.", "muted small");
    return;
  }

  let catalog = {};
  try {
    const response = await fetch("/json/course_catalog.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Course catalog unavailable");
    catalog = await response.json();
  } catch (error) {
    console.warn("Could not load course titles/links", error);
  }

  for (const course of active) {
    const info = catalog?.[course.id] || {};
    const link = document.createElement("a");
    link.className = "active-course-link";
    const page = typeof info.page === "string" ? info.page.trim() : "";
    // Never link to unknown or external destinations from catalog data.
    try {
      const url = new URL(page, window.location.origin);
      if (!page || url.origin !== window.location.origin || !/\.html$/i.test(url.pathname)) {
        throw new Error("Unrecognized course link");
      }
      link.href = url.pathname + url.search;
    } catch {
      link.href = "/courses.html";
    }
    link.setAttribute("aria-label", `Open ${info.title || course.id}, expires ${dateLabel(course.expiry)}`);

    appendText(link, "span", "🎨", "active-course-icon").setAttribute("aria-hidden", "true");
    const details = document.createElement("span");
    details.className = "active-course-text";
    appendText(details, "span", info.title || course.id, "active-course-title");
    appendText(details, "span", "Expires: " + dateLabel(course.expiry), "active-course-expiry");
    link.appendChild(details);
    root.appendChild(link);
  }
}
function showSubscriptions(profile) {
  const root = $("subscriptions");
  root.replaceChildren();
  const source = profile.subscriptions;
  const entries = Array.isArray(source)
    ? source.map((data, idx) => ({ id: String(idx + 1), data }))
    : source && typeof source === "object"
      ? Object.entries(source).map(([id, data]) => ({ id, data }))
      : [];
  if (!entries.length) {
    appendText(root, "p", "No subscription billing records are available in your student profile.", "muted");
    return;
  }
  for (const { id, data } of entries) {
    const box = document.createElement("div");
    box.className = "item";
    const s = data && typeof data === "object" ? data : { status: String(data) };
    appendText(box, "strong", s.name || s.planName || id);
    appendText(box, "p", "Status: " + (s.status || "Not recorded"), "muted");
    if (s.currentPeriodEnd || s.renewsAt || s.expiresAt) {
      appendText(box, "p", "Next renewal/end: " + dateLabel(s.currentPeriodEnd || s.renewsAt || s.expiresAt), "muted");
    }
    root.appendChild(box);
  }
}

// Optional: shows only codes explicitly linked to this student profile.
// Firestore code collections cannot be listed by students, so admins must
// sync assignedCodes to users/{uid} when allocating a code.
async function showAssignedCodes(profile, user) {
  const root = $("assigned-codes");
  const section = $("assigned-codes-section");
  root.replaceChildren();
  section.hidden = true;

  const assigned = Array.isArray(profile.assignedCodes)
    ? profile.assignedCodes : [];
  const email = String(user.email || profile.email || "").trim().toLowerCase();
  const uid = user.uid;
  const seen = new Set();

  for (const entry of assigned.slice(0, 30)) {
    if (!entry || typeof entry !== "object") continue;
    const { courseId, groupId, code } = entry;
    if (![courseId, groupId, code].every(x =>
      typeof x === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(x))) continue;
    const key = [courseId, groupId, code].join(":");
    if (seen.has(key)) continue;
    seen.add(key);

    try {
      const snap = await getDoc(doc(db, "activationCodes", courseId,
        "groups", groupId, "codes", code));
      if (!snap.exists()) continue;
      const data = snap.data();
      if (data.redeemedAt != null || data.redeemedBy != null) continue;
      const matchesUid = data.assignedUid === uid;
      const matchesEmail = email &&
        String(data.assignedEmail || "").trim().toLowerCase() === email;
      if (!matchesUid && !matchesEmail) continue;

      const item = document.createElement("div");
      item.className = "item";
      appendText(item, "strong", courseId);
      appendText(item, "p", "Activation code: " + code, "value");
      appendText(item, "p", "Learning group: " + groupId, "muted small");
      if (data.courseExpiresAt) {
        appendText(item, "p", "Course access ends: " +
          dateLabel(data.courseExpiresAt), "muted small");
      }
      root.appendChild(item);
    } catch (error) {
      console.warn("Unable to verify an assigned code", error);
    }
  }
  section.hidden = !root.children.length;
}

onAuthStateChanged(auth, async user => {
  const dashboard = document.getElementById("student-dashboard");
  const guest = document.getElementById("student-dashboard-guest");
  if (!dashboard || !guest) return;
  if (!user) {
    dashboard.hidden = true;
    guest.hidden = false;
    return;
  }
  dashboard.hidden = false;
  guest.hidden = true;
  try {
    const snapshot = await getDoc(doc(db, "users", user.uid));
    if (!snapshot.exists()) throw new Error("Your student profile was not found.");
    const profile = snapshot.data();
    setText("full-name", profile.name || user.displayName || "Not provided");
    setText("email", profile.email || user.email || "Not provided");
    await showActiveCourseCards(profile);
    showSubscriptions(profile);
    await showAssignedCodes(profile, user);
    $("loading").hidden = true;
    $("content").hidden = false;
  } catch (e) {
    console.error("Dashboard error", e);
    showError(e.message || "Couldn't load the dashboard.");
  }
});
