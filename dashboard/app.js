// upriver dashboard: renders the embedded data and drives the Sync button. No dependencies.
// Every value from the data goes into the DOM as text (textContent), never as HTML.
(function () {
  "use strict";
  var DATA = JSON.parse(document.getElementById("upriver-data").textContent);
  var REPO = DATA.repo, WORKFLOW = DATA.workflowFile, BRANCH = DATA.branch;
  var API = "https://api.github.com/repos/" + REPO + "/actions/workflows/" + encodeURIComponent(WORKFLOW);
  var ACTIONS_URL = "https://github.com/" + REPO + "/actions/workflows/" + encodeURIComponent(WORKFLOW);
  var TOKEN_KEY = "upriver.token";

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }
  function safeUrl(u) { return typeof u === "string" && u.indexOf("https://") === 0 ? u : null; }
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "href") { var s = safeUrl(v); if (s) { el.href = s; el.target = "_blank"; el.rel = "noopener noreferrer"; } }
      else el.setAttribute(k, v);
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }
  function link(text, url) { return safeUrl(url) ? h("a", { href: url }, text) : h("span", null, text); }
  function short(sha) { return sha ? sha.slice(0, 7) : "—"; }
  function when(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }
  function ago(iso) {
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (!(s >= 0)) return "";
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago";
    if (s < 172800) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " days ago";
  }
  function refPath(ref) { var i = ref.indexOf(":"); return { id: ref.slice(0, i), path: ref.slice(i + 1) }; }

  // ---------- header and tiles ----------
  $("generated").textContent = "Data from " + when(DATA.generatedAt) + " (" + ago(DATA.generatedAt) + ")";
  var resources = DATA.sources.reduce(function (n, s) { return n + s.resourceCount; }, 0);
  var changedLinks = DATA.lineage.filter(function (l) { return l.status === "changed"; }).length;
  var upstreams = DATA.sources.filter(function (s) { return s.kind === "watched"; }).length;
  function tile(n, label, warn) { return h("div", { class: "tile" + (warn ? " warn" : "") }, h("div", { class: "n" }, n), h("div", { class: "l" }, label)); }
  append($("tiles"), [
    tile(DATA.sources.length, "Sources (" + upstreams + " upstreams)"),
    tile(resources, "Resources tracked"),
    tile(DATA.lineage.length, "Borrowed-from links"),
    tile(changedLinks, "Borrowed links with upstream changes", changedLinks > 0),
  ]);

  // ---------- lineage ----------
  var STATUS_LABEL = { changed: "changed", "in-sync": "up to date", unknown: "unknown", missing: "not found" };
  function lineageRow(l) {
    var loc = refPath(l.local), up = refPath(l.upstream);
    var status;
    if (l.status === "changed") {
      status = [h("span", { class: "badge b-changed" }, l.changedFiles.length + (l.changedFiles.length === 1 ? " file changed" : " files changed")),
        h("details", null, h("summary", null, "files"), h("ul", null, l.changedFiles.map(function (f) { return h("li", { class: "mono" }, f); }))),
        l.compareUrl ? h("span", { class: "sub" }, link("compare on GitHub", l.compareUrl)) : null];
    } else {
      var why = l.status === "unknown" ? (l.commit ? "pinned commit not reachable" : "no commit pinned")
        : l.status === "missing" ? "upstream path not found in last scan" : null;
      status = [h("span", { class: "badge b-" + l.status }, STATUS_LABEL[l.status]), why ? h("span", { class: "sub" }, why) : null];
    }
    return h("tr", { "data-text": (l.local + " " + l.upstream + " " + (l.note || "")).toLowerCase() },
      h("td", null, link(l.localName || loc.path.split("/").pop(), l.localUrl), h("span", { class: "sub" }, l.local)),
      h("td", null, link(l.upstreamName || up.path.split("/").pop(), l.upstreamUrl), h("span", { class: "sub" }, l.upstream)),
      h("td", { class: "mono" }, short(l.commit)),
      h("td", null, status),
      h("td", null, l.note || ""));
  }
  if (DATA.lineage.length) append($("lineage-rows"), DATA.lineage.map(lineageRow));
  else append($("lineage-rows"), h("tr", null, h("td", { colspan: "5", class: "empty" }, "No borrowed-from links yet. Add them under lineage: in upriver.yml.")));

  // ---------- sources ----------
  function sourceRow(s) {
    var rel = s.latestRelease
      ? [link(s.latestRelease.tag, s.latestRelease.url), h("span", { class: "sub" }, when(s.latestRelease.publishedAt))]
      : s.latestTag ? [h("span", null, s.latestTag), h("span", { class: "sub" }, "tag, no release")] : "—";
    var types = Object.keys(s.countsByType).sort().map(function (t) { return s.countsByType[t] + " " + t; }).join(", ");
    return h("tr", { "data-text": (s.id + " " + s.repo + " " + s.kind).toLowerCase() },
      h("td", null, link(s.id, s.url), h("span", { class: "sub" }, s.repo), s.error ? h("span", { class: "err" }, s.error) : null),
      h("td", null, h("span", { class: "badge b-" + s.kind }, s.kind === "owned" ? "yours" : "upstream")),
      h("td", null, rel),
      h("td", null, String(s.resourceCount), types ? h("span", { class: "sub" }, types) : null),
      h("td", null, when(s.scannedAt)),
      h("td", { class: "mono" }, s.url && s.commit ? link(short(s.commit), s.url + "/commit/" + s.commit) : short(s.commit)));
  }
  append($("source-rows"), DATA.sources.map(sourceRow));

  // ---------- recent changes ----------
  var ICON = { release: "🚀", tag: "🏷️", "version-bump": "⬆️", "version-drift": "⚠️", added: "✨", removed: "🗑️", changed: "✏️" };
  var withEvents = DATA.scans.filter(function (s) { return s.events.length || s.errors.length; });
  if (!withEvents.length) {
    append($("changes"), h("p", { class: "empty" }, DATA.scans.length
      ? "No changes in the last " + DATA.scans.length + " scans."
      : "No scan history yet. It starts with the next scan."));
  }
  withEvents.forEach(function (scan) {
    var items = scan.events.map(function (e) {
      return h("li", { "data-text": (e.sourceId + " " + e.summary).toLowerCase() },
        h("span", { "aria-hidden": "true" }, ICON[e.kind] || "•"),
        h("span", { class: "src" }, e.sourceId),
        h("span", null, e.url ? link(e.summary, e.url) : e.summary,
          e.borrowedBy && e.borrowedBy.length ? h("span", { class: "by" }, "You borrowed this in " + e.borrowedBy.join(", ")) : null));
    });
    scan.errors.forEach(function (er) { items.push(h("li", null, h("span", null, "❌"), h("span", { class: "src" }, er.sourceId), h("span", { class: "err" }, er.error))); });
    append($("changes"), h("div", { class: "scan" }, h("h3", null, when(scan.at)), h("ul", null, items)));
  });

  // ---------- tabs and filter ----------
  var tabs = document.querySelectorAll("[data-tab]");
  Array.prototype.forEach.call(tabs, function (btn) {
    btn.addEventListener("click", function () {
      Array.prototype.forEach.call(tabs, function (b) {
        var on = b === btn;
        b.setAttribute("aria-selected", on ? "true" : "false");
        $("tab-" + b.getAttribute("data-tab")).hidden = !on;
      });
    });
  });
  $("filter").addEventListener("input", function () {
    var q = this.value.trim().toLowerCase();
    Array.prototype.forEach.call(document.querySelectorAll("[data-text]"), function (row) {
      row.hidden = q !== "" && row.getAttribute("data-text").indexOf(q) === -1;
    });
  });

  // ---------- token dialog ----------
  var dialog = $("token-dialog");
  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; } }
  function setToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* storage blocked */ } }
  $("actions-link").href = ACTIONS_URL;
  $("token-create").href = "https://github.com/settings/personal-access-tokens/new";
  function openDialog() {
    $("token-input").value = "";
    $("token-state").textContent = getToken() ? "A token is saved in this browser." : "No token saved.";
    if (dialog.showModal) dialog.showModal(); else window.open(ACTIONS_URL, "_blank", "noopener");
  }
  $("token-open").addEventListener("click", openDialog);
  $("token-cancel").addEventListener("click", function () { dialog.close(); });
  $("token-forget").addEventListener("click", function () { setToken(""); dialog.close(); status("Token removed from this browser."); });
  $("token-save").addEventListener("click", function () {
    var t = $("token-input").value.trim();
    if (t) { setToken(t); status("Token saved. Sync will start the scan from here."); }
    dialog.close();
  });

  // ---------- sync ----------
  var syncBtn = $("sync");
  function status(text, url, linkText) {
    var el = $("sync-status");
    el.textContent = text;
    if (url) { el.appendChild(document.createTextNode(" ")); el.appendChild(link(linkText || "View run", url)); }
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function gh(path, opts) {
    opts = opts || {};
    opts.headers = { Authorization: "Bearer " + getToken(), Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    return fetch(path, opts);
  }
  function explain(res) {
    if (res.status === 401) return "GitHub rejected the token (expired or mistyped). Update it under Token.";
    if (res.status === 403 || res.status === 404) return "The token cannot run this workflow. It needs Actions: Read and write on " + REPO + ".";
    if (res.status === 422) return "GitHub refused to start the workflow on branch " + BRANCH + ".";
    return "GitHub answered " + res.status + ".";
  }

  async function findRun(since, runId) {
    if (runId) {
      var r = await gh("https://api.github.com/repos/" + REPO + "/actions/runs/" + runId);
      return r.ok ? r.json() : null;
    }
    var res = await gh(API + "/runs?event=workflow_dispatch&per_page=5");
    if (!res.ok) return null;
    var body = await res.json();
    return (body.workflow_runs || []).filter(function (run) { return new Date(run.created_at).getTime() >= since - 60000; })[0] || null;
  }

  async function waitForNewPage() {
    var deadline = Date.now() + 10 * 60000;
    while (Date.now() < deadline) {
      await sleep(15000);
      try {
        var res = await fetch(location.pathname + "?t=" + Date.now(), { cache: "no-store" });
        if (res.ok) {
          var doc = new DOMParser().parseFromString(await res.text(), "text/html");
          var el = doc.getElementById("upriver-data");
          var fresh = el && JSON.parse(el.textContent);
          if (fresh && new Date(fresh.generatedAt) > new Date(DATA.generatedAt)) { status("Updated. Reloading…"); location.reload(); return; }
        }
      } catch (e) { /* keep polling */ }
    }
    status("The scan finished, but the new page has not been published yet. Reload in a minute.");
  }

  async function sync() {
    if (!getToken()) {
      window.open(ACTIONS_URL, "_blank", "noopener");
      status("Opened GitHub: click “Run workflow” there. Add a token under Token to sync from this page.");
      return;
    }
    syncBtn.disabled = true;
    try {
      var since = Date.now();
      status("Starting the scan…");
      var res = await gh(API + "/dispatches", { method: "POST", headers: {}, body: JSON.stringify({ ref: BRANCH }) });
      if (res.status !== 204 && res.status !== 200) { status(explain(res), ACTIONS_URL, "Open on GitHub"); return; }
      var runId = null;
      if (res.status === 200) { try { runId = (await res.json()).workflow_run_id || null; } catch (e) { /* no body */ } }
      var deadline = Date.now() + 15 * 60000, run = null;
      while (Date.now() < deadline) {
        await sleep(run ? 10000 : 5000);
        run = await findRun(since, runId).catch(function () { return null; });
        if (!run) { status("Scan requested, waiting for GitHub to start it…", ACTIONS_URL, "Open on GitHub"); continue; }
        if (run.status !== "completed") { status("Scan " + run.status.replace("_", " ") + "…", run.html_url); continue; }
        if (run.conclusion === "success") {
          status("Scan finished. Publishing the dashboard…", run.html_url);
          await waitForNewPage();
        } else {
          status("Scan " + run.conclusion + ".", run.html_url);
        }
        return;
      }
      status("Still running after 15 minutes.", run ? run.html_url : ACTIONS_URL, "Check on GitHub");
    } catch (e) {
      status("Could not reach GitHub: " + e.message);
    } finally {
      syncBtn.disabled = false;
    }
  }
  syncBtn.addEventListener("click", sync);
})();
