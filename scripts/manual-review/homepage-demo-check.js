// SPDX-License-Identifier: MPL-2.0
// Evaluate this async expression in the console/CDP of a built local homepage.
// It exercises the real hydrated islands and restores all fixtures afterwards.
// Under a Playwright runner, expose `window.__homepageDemoPress(key)` to drive
// real Enter/Escape keys; a plain console run falls back to the same submit or
// click path.
(async () => {
  const checks = [];
  const pause = (ms = 35) => new Promise((resolve) => setTimeout(resolve, ms));
  const assert = (pass, label) => {
    checks.push({ label, pass: !!pass });
    if (!pass) throw new Error(label);
  };
  const wait = async (fn, label) => {
    const end = Date.now() + 10000;
    while (!fn()) {
      if (Date.now() > end) throw new Error(`Timeout: ${label}`);
      await pause();
    }
  };
  const host = (name) => document.querySelector(`[data-fragment="${name}"]`);
  const root = (name) => host(name)?.shadowRoot;
  const text = (name) => (root(name)?.textContent ?? "").replace(/\s+/g, " ");
  const button = (name, label) =>
    [...root(name).querySelectorAll("button")].find(
      (el) =>
        (el.getAttribute("aria-label") || el.textContent.trim()).replace(
          /\s+/g,
          " ",
        ) === label,
    );
  const click = async (name, label) => {
    const el = button(name, label);
    if (!el || el.matches(":disabled"))
      throw new Error(`Missing/disabled ${name}: ${label}`);
    el.click();
    await pause();
  };
  const input = async (el, value) => {
    el.value = value;
    el.dispatchEvent(
      new Event(el.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      }),
    );
    await pause();
  };
  const reset = async (name) => {
    root(name)?.querySelector(".demo-reset")?.click();
    await pause();
  };
  const tab = (label) => click("studio", label);
  const active = (name) => root(name)?.activeElement ?? null;
  const dialog = () => root("staging").querySelector('[role="dialog"]');
  const dialogButton = (label) =>
    [...(dialog()?.querySelectorAll("footer button") ?? [])].find(
      (el) => el.textContent.trim() === label,
    );
  const press = async (el, key) => {
    if (!el) throw new Error(`Cannot press ${key} on a missing control`);
    el.focus();
    await pause();
    if (typeof window.__homepageDemoPress === "function") {
      await window.__homepageDemoPress(key);
    } else if (key === "Enter") {
      // Synthetic events do not run the browser's default activation. A plain
      // console run invokes the same form submit or button activation.
      const form = el.closest("form");
      if (form) form.requestSubmit(el.type === "submit" ? el : undefined);
      else el.click();
    } else {
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, composed: true }),
      );
    }
    await pause();
  };
  const pendingCard = () =>
    root("staging").querySelector('[data-testid="sample-scheduled-update"]');
  const windowFact = () =>
    root("staging")
      .querySelector('[data-testid="sample-scheduled-window"]')
      ?.textContent.trim();
  const phase = (selector) =>
    document.querySelector(selector)?.dataset.demoPhase;
  const distance = (value) =>
    input(root("staging").querySelector("#sample-view-distance"), value);
  const radio = async (value) => {
    const el = root("staging").querySelector(
      `input[type=radio][value="${value}"]`,
    );
    if (!el) throw new Error(`Missing apply window ${value}`);
    el.click();
    await pause();
  };
  const storageSnapshot = () =>
    JSON.stringify(
      ["localStorage", "sessionStorage"].map((name) => {
        const store = window[name];
        return Array.from({ length: store.length }, (_, index) =>
          store.key(index),
        )
          .sort()
          .map((key) => [key, store.getItem(key)]);
      }),
    );
  const recipe = () =>
    JSON.parse(
      decodeURIComponent(
        root("studio")
          .querySelector("a[download]")
          .href.split(",")
          .slice(1)
          .join(","),
      ),
    );
  try {
    for (const name of ["server", "studio", "staging"]) {
      host(name).scrollIntoView({ behavior: "instant", block: "center" });
      await wait(
        () => host(name).dataset.state === "ready",
        `${name} hydration`,
      );
    }
    assert(
      ["server", "studio", "staging"].every(
        (name) =>
          !root(name).querySelector(".demo-result") &&
          root(name).querySelector(".demo-heading .demo-reset"),
      ),
      "all demos use concise status announcements and consistent header actions",
    );
    await reset("server");
    await click("server", "Stop");
    await wait(() => !!button("server", "Start Server"), "stop");
    assert(
      root("server")
        .querySelectorAll(".server-resources dd")[1]
        .textContent.trim()
        .startsWith("0") &&
        document.querySelector("[data-world-state]").dataset.worldState ===
          "stopped",
      "stop releases sample RAM and extinguishes entrance",
    );
    await click("server", "Start Server");
    await wait(
      () =>
        !!button("server", "Stop") &&
        !button("server", "Stop").matches(":disabled"),
      "start",
    );
    assert(
      root("server")
        .querySelectorAll(".server-resources dd")[0]
        .textContent.trim()
        .startsWith("3") &&
        document.querySelector("[data-world-state]").dataset.worldState ===
          "running",
      "start restores players, resources and entrance",
    );
    await click("server", "Restart");
    assert(
      document.querySelector("[data-world-state]").dataset.worldState ===
        "stopped",
      "restart dims entrance while busy",
    );
    await reset("server");
    await pause(1200);
    assert(
      text("server").includes("Server ready") && !!button("server", "Stop"),
      "server reset cancels pending action",
    );
    await reset("studio");
    await input(
      root("studio").querySelector('[aria-label="Search sample catalog"]'),
      "no-such-mod",
    );
    assert(
      root("studio").querySelector(".demo-empty h4").textContent ===
        "No results",
      "catalog empty state has a clear title and recovery action",
    );
    await click("studio", "Clear filters");
    await click("studio", "Next");
    assert(
      root("studio").querySelectorAll(".studio-catalog-item").length === 4,
      "catalog paging keeps a populated working surface",
    );
    await click("studio", "Previous");
    await click("studio", "Add Waystones");
    await tab("Your pack 8");
    assert(
      text("studio").includes("Balm") &&
        document.querySelector("#features").dataset.demoPhase === "curating",
      "dependency addition and Studio light reflect eight mods",
    );
    await click("studio", "Check updates");
    await click("studio", "Update all");
    assert(
      button("studio", "Update all").matches(":disabled"),
      "sample updates complete",
    );
    root("studio").querySelector('[aria-label="Select lithium"]').click();
    await pause();
    await input(
      root("studio").querySelector('[aria-label="Search sample mods"]'),
      "Waystones",
    );
    root("studio").querySelector('[aria-label="Select all mods"]').click();
    await pause();
    await input(
      root("studio").querySelector('[aria-label="Search sample mods"]'),
      "",
    );
    assert(
      root("studio").querySelector('[aria-label="Select lithium"]').checked &&
        root("studio").querySelector('[aria-label="Select waystones"]').checked,
      "filtered select-all preserves hidden selections",
    );
    await click("studio", "Pin selected");
    await tab("Export");
    const selectedTab = root("studio")
      .querySelector("#studio-demo-tab-export")
      .getBoundingClientRect();
    const tabStrip = root("studio")
      .querySelector("[data-carbon-tabs]")
      .getBoundingClientRect();
    assert(
      selectedTab.left >= tabStrip.left - 1 &&
        selectedTab.right <= tabStrip.right + 1,
      "selected tab remains visible in a narrow strip",
    );
    await input(
      root("studio").querySelector('[aria-label="Export format"]'),
      "packwiz",
    );
    root("studio").querySelector(".studio-client input").click();
    await pause();
    await click("studio", "Build export preview");
    const built = recipe();
    assert(
      !button("studio", "Build export preview") &&
        root("studio").querySelectorAll("a[download]").length === 1,
      "ready exports have one primary download action",
    );
    assert(
      built.mods.length === 6 &&
        built.overrides.length === 1 &&
        built.excluded.length === 2 &&
        built.format === "packwiz",
      "server export filters client mods and overrides",
    );
    assert(
      built.mods.find((m) => m.slug === "lithium").version === "sample.1" &&
        built.mods.find((m) => m.slug === "fabric-api").version === "sample.2",
      "download includes updated and pinned versions",
    );
    assert(
      !built.playable &&
        built.files.includes("pack.toml") &&
        document.querySelector("#features").dataset.demoPhase === "ready",
      "manifest is labelled sample and lights ready state",
    );
    await input(
      root("studio").querySelector('[aria-label="Export format"]'),
      "mrpack",
    );
    assert(
      !root("studio").querySelector("a[download]"),
      "option changes invalidate stale downloads",
    );
    await tab("Your pack 8");
    await click("studio", "Remove Balm");
    assert(
      !button("studio", "Remove Waystones") &&
        !!button("studio", "Remove Jade"),
      "removing a library cascades without removing unrelated mods",
    );
    await tab("Overrides 3");
    root("studio").querySelector(".studio-file summary").click();
    await pause();
    assert(
      text("studio").includes("view-distance=10"),
      "override contents can be inspected",
    );
    await reset("studio");
    await tab("Your pack 6");
    root("studio").querySelector('[aria-label="Select all mods"]').click();
    await pause();
    await click("studio", "Remove selected");
    await tab("Export");
    assert(
      button("studio", "Build export preview").matches(":disabled"),
      "empty packs cannot export",
    );
    await reset("studio");
    await reset("staging");
    // Measure only the scheduling flow, after every island has loaded.
    performance.clearResourceTimings();
    const storageBefore = storageSnapshot();
    const serverBefore = text("server");
    const studioBefore = text("studio");
    const worldBefore =
      document.querySelector("[data-world-state]").dataset.worldState;
    const studioPhaseBefore = phase("#features");
    assert(
      root("staging").querySelector(".unsaved-bar") &&
        root("staging").querySelector("#sample-view-distance").value === "12" &&
        text("staging").includes("Live server: 10 chunks") &&
        !text("staging").includes("Scheduled:"),
      "one sample field starts unsaved without changing the live value",
    );
    await distance("10");
    assert(
      !root("staging").querySelector(".unsaved-bar") &&
        text("staging").includes("No unsaved changes"),
      "matching the live value is a no-op",
    );
    await distance("12");
    const schedule = button("staging", "Schedule changes");
    await press(schedule, "Enter");
    assert(
      !!dialog() && active("staging")?.id === "sample-dialog-title",
      "Enter opens the schedule dialog and moves focus to its title",
    );
    assert(
      [
        ...root("staging").querySelectorAll(
          '[role="radiogroup"] input[type=radio]',
        ),
      ]
        .map((el) => el.value)
        .join(",") === "next_restart,idle,at_time" &&
        text("staging").includes("Next restart") &&
        text("staging").includes("When empty") &&
        text("staging").includes("Pick a time") &&
        !text("staging").includes("Apply now") &&
        !text("staging").includes("cron"),
      "the chooser offers only the published restart, idle and time windows",
    );
    await press(active("staging"), "Escape");
    assert(
      !dialog() && active("staging") === schedule,
      "Escape closes the dialog and returns focus to the trigger",
    );
    await press(schedule, "Enter");
    await press(dialogButton("Schedule changes"), "Enter");
    assert(
      !dialog() &&
        !!pendingCard() &&
        active("staging")?.id === "sample-scheduled-title" &&
        text("staging").includes("Live server: 10 chunks") &&
        text("staging").includes("Scheduled: 12 chunks") &&
        text("staging").includes("1 change waiting") &&
        phase("#updates") === "staged",
      "Enter schedules the reviewed field, keeps the live value and marks it staged",
    );
    const pendingStyle = getComputedStyle(pendingCard());
    assert(
      pendingStyle.borderTopWidth === "1px" &&
        pendingStyle.borderTopStyle === "solid",
      "the pending card has a visible outline in the embedded sample",
    );
    await click("staging", "Review schedule");
    assert(
      !!dialog() &&
        text("staging").includes("Changes in this schedule") &&
        !!root("staging").querySelector(
          '[aria-label="Remove scheduled change: View distance"]',
        ),
      "review shows the single staged change",
    );
    await radio("idle");
    await input(root("staging").querySelector("input[type=number]"), "5");
    await press(dialogButton("Save schedule"), "Enter");
    assert(
      !dialog() &&
        !!pendingCard() &&
        windowFact() === "When empty" &&
        text("staging").includes("Simulate empty window") &&
        phase("#updates") === "staged",
      "review can change the apply window without publishing",
    );
    await click("staging", "Simulate empty window");
    assert(
      !!root("staging").querySelector('[role="progressbar"]') &&
        root("staging").querySelectorAll(".apply-steps li").length === 3 &&
        phase("#updates") === "applying",
      "the simulated idle window shows the three-step apply",
    );
    await wait(
      () => root("staging").querySelector(".applied-diff"),
      "idle result",
    );
    const idleResult = root("staging")
      .querySelector(".applied-diff")
      .textContent.replace(/\s+/g, " ");
    assert(
      idleResult.includes("10 chunks") &&
        idleResult.includes("12 chunks") &&
        idleResult.includes("When empty") &&
        text("staging").includes("Live server: 12 chunks") &&
        phase("#updates") === "applied",
      "only the reviewed snapshot publishes when the idle window is reached",
    );
    await click("staging", "Schedule another change");
    await distance("16");
    await click("staging", "Schedule changes");
    await radio("at_time");
    const scheduleSubmit = dialogButton("Schedule changes");
    await press(scheduleSubmit, "Enter");
    assert(
      !!dialog() &&
        !!root("staging").querySelector('.dialog-error[role="alert"]') &&
        root("staging")
          .querySelector('.dialog-error[role="alert"]')
          .textContent.includes("future"),
      "a missing timestamp blocks scheduling and announces the reason",
    );
    const future = new Date(Date.now() + 3600000);
    const pad = (value) => String(value).padStart(2, "0");
    const local = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(
      future.getDate(),
    )}T${pad(future.getHours())}:${pad(future.getMinutes())}`;
    await input(
      root("staging").querySelector('input[type="datetime-local"]'),
      local,
    );
    await press(scheduleSubmit, "Enter");
    assert(
      !dialog() &&
        !!pendingCard() &&
        windowFact().includes(String(future.getFullYear())) &&
        pendingCard()
          .querySelector(".card-window-detail")
          .textContent.includes("Stored as UTC") &&
        text("staging").includes("Advance to scheduled time"),
      "the chosen local time is staged as a dated window",
    );
    await click("staging", "Advance to scheduled time");
    await wait(
      () => root("staging").querySelector(".applied-diff"),
      "timed result",
    );
    const timedResult = root("staging")
      .querySelector(".applied-diff")
      .textContent.replace(/\s+/g, " ");
    assert(
      timedResult.includes("12 chunks") &&
        timedResult.includes("16 chunks") &&
        timedResult.includes(String(future.getFullYear())) &&
        text("staging").includes("Live server: 16 chunks") &&
        phase("#updates") === "applied",
      "the timed window publishes only at the simulated timestamp",
    );
    await click("staging", "Schedule another change");
    await distance("8");
    await click("staging", "Schedule changes");
    await press(dialogButton("Schedule changes"), "Enter");
    assert(
      !!pendingCard() &&
        windowFact() === "Next restart" &&
        text("staging").includes("Simulate next restart"),
      "the restart window is the default staged choice",
    );
    await click("staging", "Review schedule");
    await click("staging", "Remove scheduled change: View distance");
    assert(
      !!dialog() &&
        !pendingCard() &&
        text("staging").includes("No scheduled changes remain") &&
        !!dialogButton("Close") &&
        !dialogButton("Save schedule"),
      "removing the staged change leaves an empty review with only Close",
    );
    await click("staging", "Close");
    assert(
      !dialog() &&
        !pendingCard() &&
        text("staging").includes("Live server: 16 chunks") &&
        text("staging").includes("No unsaved changes") &&
        active("staging")?.id === "sample-settings-title",
      "deleting the schedule keeps the live value and returns focus to settings",
    );
    await distance("10");
    await click("staging", "Schedule changes");
    await press(dialogButton("Schedule changes"), "Enter");
    await click("staging", "Simulate next restart");
    assert(
      !!root("staging").querySelector('[role="progressbar"]') &&
        phase("#updates") === "applying",
      "the simulated restart starts applying the staged snapshot",
    );
    await reset("staging");
    await pause(1300);
    assert(
      !root("staging").querySelector('[role="progressbar"]') &&
        !root("staging").querySelector(".applied-diff") &&
        !pendingCard() &&
        text("staging").includes("Live server: 10 chunks") &&
        !!root("staging").querySelector(".unsaved-bar") &&
        phase("#updates") === "review",
      "reset cancels an in-flight simulated restart",
    );
    const panelTraffic = performance
      .getEntriesByType("resource")
      .filter((entry) =>
        /(?:carbonpanel\.v1|connectrpc|\/rpc\/|\/api\/)/i.test(entry.name),
      );
    assert(
      panelTraffic.length === 0 && storageSnapshot() === storageBefore,
      "scheduling makes no panel API request and writes no browser storage",
    );
    assert(
      text("server") === serverBefore &&
        text("studio") === studioBefore &&
        document.querySelector("[data-world-state]").dataset.worldState ===
          worldBefore &&
        phase("#features") === studioPhaseBefore,
      "scheduling leaves the Server and Studio fixtures untouched",
    );
    assert(
      document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
      "decorative effects and controls stay within the viewport",
    );
    return { pass: true, checks };
  } catch (error) {
    return { pass: false, error: String(error), checks };
  } finally {
    for (const name of ["server", "studio", "staging"]) await reset(name);
  }
})();
