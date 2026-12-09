// upriver dashboard. No dependencies. Every value from the data goes into the DOM as text
// (textContent), never as HTML. In "local" mode (served by `upriver ui`) it also drives Sync
// and edits upriver.yml through the local API; in "static" mode it is a read-only snapshot.
(function () {
  "use strict";
  var PAGE = JSON.parse(document.getElementById("upriver-data").textContent);
  var LOCAL = PAGE.mode === "local";
  var ALL = "*";
  var current = PAGE.projects.length === 1 ? PAGE.projects[0].id : ALL;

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
      else if (k === "onclick") el.addEventListener("click", v);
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
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function link(text, url) { return safeUrl(url) ? h("a", { href: url }, text) : h("span", null, text); }
  function short(sha) { return sha ? sha.slice(0, 7) : "—"; }
  function when(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }
  function refPath(ref) { var i = ref.indexOf(":"); return { id: ref.slice(0, i), path: ref.slice(i + 1) }; }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function visible() {
    return PAGE.projects.filter(function (p) { return current === ALL || p.id === current; });
  }
  function multi() { return PAGE.projects.length > 1; }
  function notice(text) { var el = $("notice"); el.textContent = text || ""; el.hidden = !text; }

  // ---------- local API ----------
  function api(method, path, body) {
    var opts = { method: method, headers: { "x-upriver-token": PAGE.apiToken } };
    if (body) { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || "The local server answered " + res.status + ".");
        return data;
      });
    });
  }
  function refresh() {
    return api("GET", "/api/data").then(function (page) { PAGE.projects = page.projects; PAGE.generatedAt = page.generatedAt; render(); });
  }
  /** Runs an edit, then reloads the data; errors show in the notice bar. */
  function act(path, body, done) {
    notice("");
    return api("POST", path, body).then(function (res) { if (done) done(res); return refresh(); })
      .catch(function (e) { notice(e.message); throw e; });
  }

  // ---------- header ----------
  function renderHeader() {
    var projects = visible();
    var where = projects.length === 1 && projects[0].dir ? projects[0].dir : plural(projects.length, "repo", "repos");
    $("generated").textContent = LOCAL
      ? where
      : "Read-only snapshot from " + when(PAGE.generatedAt) + ". Run “upriver ui” to sync and edit.";
    $("sync-box").hidden = !LOCAL;
    Array.prototype.forEach.call(document.querySelectorAll(".edit-only"), function (el) { if (!LOCAL) el.hidden = true; });
    var pick = $("project");
    $("project-pick").hidden = !multi();
    if (multi() && !pick.options.length) {
      append(pick, h("option", { value: ALL }, "All repos"));
      PAGE.projects.forEach(function (p) { append(pick, h("option", { value: p.id }, p.name)); });
      pick.value = current;
    }
    Array.prototype.forEach.call(document.querySelectorAll(".proj-field"), function (label) {
      label.hidden = !(multi() && current === ALL);
      var sel = clear(label.querySelector("select"));
      PAGE.projects.forEach(function (p) { append(sel, h("option", { value: p.id }, p.name)); });
    });
  }

  // ---------- tiles ----------
  function renderTiles() {
    var sources = 0, upstreams = 0, resources = 0, links = 0, changed = 0;
    visible().forEach(function (p) {
      if (!p.data) return;
      sources += p.data.sources.length;
      upstreams += p.data.sources.filter(function (s) { return s.kind === "watched"; }).length;
      resources += p.data.sources.reduce(function (n, s) { return n + s.resourceCount; }, 0);
      links += p.data.lineage.length;
      changed += p.data.lineage.filter(function (l) { return l.status === "changed"; }).length;
    });
    function tile(n, label, warn) { return h("div", { class: "tile" + (warn ? " warn" : "") }, h("div", { class: "n" }, n), h("div", { class: "l" }, label)); }
    append(clear($("tiles")), [
      tile(sources, "Sources (" + upstreams + " upstreams)"),
      tile(resources, "Resources tracked"),
      tile(links, "Borrowed-from links"),
      tile(changed, "Need review (upstream changed)", changed > 0),
    ]);
  }

  // ---------- lineage, grouped by upstream source ----------
  var STATUS_LABEL = { changed: "changed", "in-sync": "up to date", unknown: "unknown", missing: "not found" };
  function lineageActions(p, l) {
    if (!LOCAL) return null;
    var ref = { project: p.id, local: l.local, upstream: l.upstream };
    var out = [];
    if (l.status === "changed") out.push(h("button", { type: "button", onclick: function () { showDiff(p, l); } }, "Diff"));
    if ((l.status === "changed" || l.status === "unknown") && l.upstreamHead) {
      out.push(h("button", { type: "button", class: "primary", title: "Pin this link to upstream " + short(l.upstreamHead),
        onclick: function (ev) { ev.target.disabled = true; act("/api/lineage/reviewed", ref).catch(function () { ev.target.disabled = false; }); } }, "Mark reviewed"));
    }
    if (l.origin === "config") {
      out.push(h("button", { type: "button", class: "link danger", onclick: function () {
        if (confirm("Remove the link " + l.local + " ← " + l.upstream + " from upriver.yml?")) act("/api/lineage/remove", ref).catch(function () {});
      } }, "Remove"));
    } else {
      out.push(h("span", { class: "sub", title: "Declared with borrowed_from: in the resource itself" }, "from frontmatter"));
    }
    return h("td", { class: "row-actions" }, out);
  }
  function lineageRow(p, l) {
    var loc = refPath(l.local), up = refPath(l.upstream);
    var status;
    if (l.status === "changed") {
      status = [h("span", { class: "badge b-changed" }, plural(l.changedFiles.length, "file changed", "files changed")),
        h("details", null, h("summary", null, "files"), h("ul", null, l.changedFiles.map(function (f) { return h("li", { class: "mono" }, f); }))),
        l.compareUrl ? h("span", { class: "sub" }, link("compare on GitHub", l.compareUrl)) : null];
    } else {
      var why = l.status === "unknown" ? (l.commit ? "pinned commit not checked yet: run Sync" : "no commit pinned")
        : l.status === "missing" ? "upstream path not found in last scan" : null;
      status = [h("span", { class: "badge b-" + l.status }, STATUS_LABEL[l.status]), why ? h("span", { class: "sub" }, why) : null];
    }
    return h("tr", { "data-text": (p.name + " " + l.local + " " + l.upstream + " " + (l.note || "")).toLowerCase() },
      h("td", null, link(l.localName || loc.path.split("/").pop(), l.localUrl), h("span", { class: "sub" }, l.local)),
      h("td", null, link(l.upstreamName || up.path.split("/").pop(), l.upstreamUrl), h("span", { class: "sub" }, up.path)),
      h("td", { class: "mono" }, short(l.commit)),
      h("td", null, status),
      h("td", null, l.note || ""),
      lineageActions(p, l));
  }
  function renderLineage() {
    var body = clear($("lineage-rows"));
    var cols = LOCAL ? "6" : "5";
    var groups = [];
    visible().forEach(function (p) {
      if (p.error) { append(body, h("tr", null, h("td", { colspan: cols, class: "err" }, p.name + ": " + p.error))); return; }
      var byUp = {};
      p.data.lineage.forEach(function (l) {
        var id = refPath(l.upstream).id;
        if (!byUp[id]) { byUp[id] = { p: p, id: id, links: [] }; groups.push(byUp[id]); }
        byUp[id].links.push(l);
      });
    });
    // Groups with changes first, then by name.
    function changedIn(g) { return g.links.filter(function (l) { return l.status === "changed"; }).length; }
    groups.sort(function (a, b) { return (changedIn(b) > 0) - (changedIn(a) > 0) || a.id.localeCompare(b.id); });
    groups.forEach(function (g) {
      var src = g.p.data.sources.filter(function (s) { return s.id === g.id; })[0];
      var n = changedIn(g);
      var label = [h("strong", null, g.id), src ? h("span", { class: "muted" }, " · " + src.repo) : h("span", { class: "err" }, " · not a source in upriver.yml"),
        h("span", { class: "muted" }, " · " + plural(g.links.length, "link", "links")), n ? h("span", { class: "badge b-changed" }, n + " to review") : null,
        multi() && current === ALL ? h("span", { class: "badge b-project" }, g.p.name) : null];
      append(body, h("tr", { class: "group", "data-text": (g.p.name + " " + g.id + " " + (src ? src.repo : "")).toLowerCase() }, h("th", { colspan: cols, scope: "rowgroup" }, label)));
      g.links.forEach(function (l) { append(body, lineageRow(g.p, l)); });
    });
    if (!groups.length && !body.firstChild) {
      append(body, h("tr", null, h("td", { colspan: cols, class: "empty" }, LOCAL
        ? "No borrowed-from links yet. Add one with “Add link”, or put borrowed_from: <source>:<path> in a skill or agent's frontmatter."
        : "No borrowed-from links yet.")));
    }
    // Suggestions for the Add link form: resources of the scanned sources.
    var owned = clear($("owned-list")), watched = clear($("watched-list"));
    visible().forEach(function (p) {
      (p.data ? p.data.sources : []).forEach(function (s) {
        (s.resources || []).forEach(function (r) {
          append(s.kind === "owned" ? owned : watched, h("option", { value: s.id + ":" + r.path }, r.type + " " + r.name));
        });
      });
    });
  }

  // ---------- sources ----------
  function sourceRow(p, s) {
    var rel = s.latestRelease
      ? [link(s.latestRelease.tag, s.latestRelease.url), h("span", { class: "sub" }, when(s.latestRelease.publishedAt))]
      : s.latestTag ? [h("span", null, s.latestTag), h("span", { class: "sub" }, "tag, no release")] : "—";
    var types = Object.keys(s.countsByType).sort().map(function (t) { return s.countsByType[t] + " " + t; }).join(", ");
    var actions = LOCAL ? h("td", { class: "row-actions" }, h("button", { type: "button", class: "link danger", onclick: function () {
      var uses = p.data.lineage.filter(function (l) { return l.origin === "config" && (refPath(l.local).id === s.id || refPath(l.upstream).id === s.id); }).length;
      var msg = "Remove source " + s.id + " from upriver.yml?" + (uses ? " Its " + plural(uses, "borrowed-from link", "borrowed-from links") + " will be removed too." : "");
      if (confirm(msg)) act("/api/sources/remove", { project: p.id, id: s.id }, function (r) { if (r.linksRemoved) notice("Removed " + s.id + " and " + plural(r.linksRemoved, "link", "links") + "."); }).catch(function () {});
    } }, "Remove")) : null;
    return h("tr", { "data-text": (p.name + " " + s.id + " " + s.repo + " " + s.kind).toLowerCase() },
      h("td", null, link(s.id, s.url), h("span", { class: "sub" }, s.repo), multi() && current === ALL ? h("span", { class: "badge b-project" }, p.name) : null,
        s.error ? h("span", { class: "err" }, s.error) : null),
      h("td", null, h("span", { class: "badge b-" + s.kind }, s.kind === "owned" ? "yours" : "upstream")),
      h("td", null, rel),
      h("td", null, String(s.resourceCount), types ? h("span", { class: "sub" }, types) : null),
      h("td", null, when(s.scannedAt)),
      h("td", { class: "mono" }, s.url && s.commit ? link(short(s.commit), s.url + "/commit/" + s.commit) : short(s.commit)),
      actions);
  }
  function renderSources() {
    var body = clear($("source-rows"));
    var cols = LOCAL ? "7" : "6";
    var any = false;
    visible().forEach(function (p) {
      if (p.error) { append(body, h("tr", null, h("td", { colspan: cols, class: "err" }, p.name + ": " + p.error))); return; }
      p.data.sources.forEach(function (s) { any = true; append(body, sourceRow(p, s)); });
    });
    if (!any) append(body, h("tr", null, h("td", { colspan: cols, class: "empty" }, LOCAL
      ? "No sources yet. Click “Add source”: add this repo as yours (repo “.”) and each repo you borrow from as an upstream, then Sync."
      : "No sources.")));
  }

  // ---------- recent changes ----------
  var ICON = { release: "🚀", tag: "🏷️", "version-bump": "⬆️", "version-drift": "⚠️", added: "✨", removed: "🗑️", changed: "✏️" };
  function renderChanges() {
    var box = clear($("changes"));
    var scans = [], total = 0;
    visible().forEach(function (p) {
      if (!p.data) return;
      total += p.data.scans.length;
      p.data.scans.forEach(function (s) { if (s.events.length || s.errors.length) scans.push({ p: p, s: s }); });
    });
    scans.sort(function (a, b) { return a.s.at < b.s.at ? 1 : a.s.at > b.s.at ? -1 : 0; });
    if (!scans.length) {
      append(box, h("p", { class: "empty" }, total ? "No changes in the last " + plural(total, "scan", "scans") + "." : "No scan history yet. It starts with the next Sync."));
    }
    scans.forEach(function (x) {
      var scan = x.s;
      var items = scan.events.map(function (e) {
        return h("li", { "data-text": (x.p.name + " " + e.sourceId + " " + e.summary).toLowerCase() },
          h("span", { "aria-hidden": "true" }, ICON[e.kind] || "•"),
          h("span", { class: "src" }, e.sourceId),
          h("span", null, e.url ? link(e.summary, e.url) : e.summary,
            e.borrowedBy && e.borrowedBy.length ? h("span", { class: "by" }, "You borrowed this in " + e.borrowedBy.join(", ")) : null));
      });
      scan.errors.forEach(function (er) { items.push(h("li", null, h("span", null, "❌"), h("span", { class: "src" }, er.sourceId), h("span", { class: "err" }, er.error))); });
      append(box, h("div", { class: "scan" }, h("h3", null, when(scan.at), multi() && current === ALL ? h("span", { class: "badge b-project" }, x.p.name) : null), h("ul", null, items)));
    });
  }

  function applyFilter() {
    var q = $("filter").value.trim().toLowerCase();
    Array.prototype.forEach.call(document.querySelectorAll("[data-text]"), function (row) {
      row.hidden = q !== "" && row.getAttribute("data-text").indexOf(q) === -1;
    });
  }

  function render() {
    renderHeader();
    renderTiles();
    renderLineage();
    renderSources();
    renderChanges();
    applyFilter();
  }

  // ---------- tabs, filter, project picker ----------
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
  $("filter").addEventListener("input", applyFilter);
  $("project").addEventListener("change", function () { current = this.value; render(); });

  // ---------- add forms ----------
  function wireForm(openId, formId, path, toBody) {
    var form = $(formId);
    $(openId).addEventListener("click", function () { form.hidden = !form.hidden; if (!form.hidden) form.querySelector("input").focus(); });
    form.querySelector("[data-cancel]").addEventListener("click", function () { form.reset(); form.hidden = true; });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = form.elements;
      var body = toBody(f);
      body.project = current !== ALL ? current : f.project.value;
      var btn = form.querySelector("[type=submit]");
      btn.disabled = true;
      act(path, body).then(function () { form.reset(); form.hidden = true; }, function () {}).then(function () { btn.disabled = false; });
    });
  }
  if (LOCAL) {
    wireForm("source-open", "source-form", "/api/sources/add", function (f) { return { id: f.id.value, repo: f.repo.value, kind: f.kind.value }; });
    wireForm("link-open", "link-form", "/api/lineage/add", function (f) {
      return { local: f.local.value, upstream: f.upstream.value, commit: f.commit.value, note: f.note.value };
    });
  }

  // ---------- diff ----------
  var dialog = $("diff-dialog");
  $("diff-close").addEventListener("click", function () { dialog.close(); });
  function showDiff(p, l) {
    $("diff-title").textContent = (l.upstreamName || refPath(l.upstream).path) + ": upstream changes";
    $("diff-sub").textContent = l.upstream + "  " + short(l.commit) + " → " + short(l.upstreamHead) + "  (you borrowed it in " + l.local + ")";
    var pre = clear($("diff-body"));
    pre.textContent = "Loading…";
    dialog.showModal();
    var q = "?project=" + encodeURIComponent(p.id) + "&local=" + encodeURIComponent(l.local) + "&upstream=" + encodeURIComponent(l.upstream);
    api("GET", "/api/diff" + q).then(function (r) {
      clear(pre);
      if (!r.diff) { pre.textContent = "No differences under this path."; return; }
      r.diff.split("\n").forEach(function (line) {
        var c = line[0] === "+" && line.indexOf("+++") !== 0 ? "add" : line[0] === "-" && line.indexOf("---") !== 0 ? "del"
          : line.indexOf("@@") === 0 ? "hunk" : line.indexOf("diff ") === 0 ? "file" : null;
        append(pre, h("span", { class: "line" + (c ? " " + c : "") }, line || " "));
      });
    }, function (e) { pre.textContent = e.message; });
  }

  // ---------- sync ----------
  var syncBtn = $("sync");
  function syncStatus(text) { $("sync-status").textContent = text; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function follow() {
    syncBtn.disabled = true;
    try {
      for (;;) {
        var job = await api("GET", "/api/sync");
        var last = job.log.length ? job.log[job.log.length - 1] : "starting…";
        if (job.running) { syncStatus("Syncing: " + last); await sleep(1200); continue; }
        await refresh();
        syncStatus(job.errors.length ? "Synced with errors: " + job.errors.join("; ") : "Synced " + when(job.finishedAt) + ". " + last);
        return;
      }
    } catch (e) {
      syncStatus("Sync failed: " + e.message);
    } finally {
      syncBtn.disabled = false;
    }
  }
  if (LOCAL) {
    syncBtn.addEventListener("click", function () {
      notice("");
      syncStatus("Starting…");
      api("POST", "/api/sync", current === ALL ? {} : { project: current }).then(follow, function (e) { syncStatus(e.message); });
    });
    // Pick up a sync that is already running (e.g. after a reload).
    api("GET", "/api/sync").then(function (job) { if (job.running) follow(); }, function () {});
  }

  render();
})();
