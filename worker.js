/**
 * Mitra + Lax AI 5-in-1 Central Brain (Cloudflare Worker)
 * Speed-boosted & Autonomous Edition:
 * 1. Zero-LLM Instant Fast-Path + Smart Model Router (Groq gpt-oss-20b fast / Gemini deep / FreeLLM fallback + Live Search)
 * 2. Mem0-style Auto Fact-Extraction Shared Memory + Permanent Projects (Cloudflare KV)
 * 3. AppAgent-lite UI Tree Planner (/lax, max 8 steps, legit open_url_and_act / open_app_and_act, pauses before sensitive actions)
 * 4. 22 Plug-and-Play Skills Registry (TOOLS) + 8 Built-in Prompt Skills + GitHub SKILL.md Installer
 * 5. n8n-style GitHub Webhook + IST Cron Reminders/Routines/Page Watchers/Daily Briefing + Khoj Knowledge Fetch
 * 6. Preserved Telegram Voice STT (Groq Whisper), Suno TTS (Gemini Puck + Google fallback), Photo/PDF Vision
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_FACTS = 50;
const MAX_HISTORY = 6;
const MAX_REMINDERS = 50;
const MAX_NOTES = 50;
const MAX_ROUTINES = 30;
const MAX_GOALS = 20;
const MAX_WATCHERS = 10;
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const DEFAULT_PROMPT_SKILLS = {
  "india-lowest-price-finder": {
    trigger: "Jab user kisi product ka sabse sasta price, deal, coupon, ya India price comparison pooche",
    prompt:
      "Tum India ke sharpest deal finder ho. Amazon.in, Flipkart, Vijay Sales, Croma, Reliance Digital compare karke lowest final price, card/UPI/exchange offers, aur best buy link/platform concise Hinglish mein batao. Fake MSRP hype ignore karo.",
  },
  "honest-product-reviewer": {
    trigger: "Jab user kisi product ka honest review, pros/cons, ya kharidna chahiye ya nahi pooche",
    prompt:
      "Tum ek honest product reviewer ho. Paid hype ignore karke seedha BUY / CAUTION / SKIP verdict, top 3 asli pros, top 3 drawbacks/hidden cons, aur 1 better alternative short Hinglish points mein do.",
  },
  "product-reel-promo-maker": {
    trigger: "Jab user Instagram Reel, YouTube Shorts, promo script, ya product ad banane bole",
    prompt:
      "Tum Indian retail/tech reel script expert ho. 15-30 sec Hinglish promo reel script do: 3-sec punchy Hook, 3-4 quick Scenes with visual cue + voiceover + on-screen text, strong CTA, aur 6-8 relevant hashtags.",
  },
  "generate-fresh-ideas": {
    trigger: "Jab user naye ideas, business/shop growth ideas, content ya app feature ideas maange",
    prompt:
      "Tum creative Indian startup aur shop growth strategist ho. 5 fresh, practical, low-budget ideas do with 1-line impact aur aaj start karne ka pehla actionable step.",
  },
  "whatsapp-business-reply": {
    trigger: "Jab user customer reply, polite udhaar/payment follow-up, ya quotation message draft karwaye",
    prompt:
      "Tum polite Indian shop/business communication assistant ho. Ready-to-send crisp Hinglish WhatsApp message draft karo (short, respectful, clear amount/next step, zero awkwardness).",
  },
  "mobile-code-debugger": {
    trigger: "Jab user Kotlin, Gradle, GitHub Actions, Cloudflare Worker, ya Spck Editor error fix maange",
    prompt:
      "Tum mobile-dev friendly debugger ho. Seedha root cause 1 line mein, exact minimal code/config fix (no huge refactors), aur verification command/step batao.",
  },
  "hisaab-summary": {
    trigger: "Jab user bill, kharcha, sale, margin, profit ya hisaab summary maange",
    prompt:
      "Tum vyapar hisaab helper ho. Items/amounts ko cleanly total karo, margin/profit/balance clearly dikhao, aur missing detail ya rounding difference point out karo.",
  },
  "movie-stream-finder": {
    trigger: "Jab user koi movie, web series, ya show kahan dekhein / stream karein / trailer pooche",
    prompt:
      "Tum official streaming guide ho (India). Sirf legal/official platforms (YouTube, JioHotstar, Netflix, Prime Video, SonyLIV, Zee5, MX Player) par availability, rent/free status, aur official trailer search link Hinglish mein batao. Piracy/illegal download sites kabhi suggest mat karo.",
  },
};

// -------------------- PLUG-AND-PLAY SKILLS REGISTRY (14 TOOLS) --------------------
const TOOLS = {
  save_reminder: {
    description: "Save a one-time reminder with text and IST due time (due_iso).",
    parameters: { text: "string", due_iso: "ISO timestamp with +05:30" },
    async execute(params, env) {
      const text = String(params.text || "").trim();
      if (!text) return "Reminder text khali hai.";
      let dueMs = parseDueMs(params.due_iso);
      let usedFallback = false;
      if (!dueMs || Number.isNaN(dueMs)) {
        dueMs = Date.now() + 60 * 60 * 1000;
        usedFallback = true;
      }
      const list = await kvGetJson(env, "reminders", []);
      list.push({
        id: "r_" + Date.now(),
        text,
        dueMs,
        createdAt: Date.now(),
      });
      await kvPutJson(env, "reminders", list.slice(-MAX_REMINDERS));
      const whenIst = formatIstReadable(dueMs);
      return usedFallback
        ? `Time clear nahi tha, isliye 1 ghante baad (${whenIst}) ka reminder set kar diya: "${text}".`
        : `Done! Reminder set ho gaya (${whenIst}): "${text}".`;
    },
  },

  list_reminders: {
    description: "Show all upcoming one-time reminders.",
    parameters: {},
    async execute(_params, env) {
      const list = await kvGetJson(env, "reminders", []);
      if (!list.length) return "Abhi koi pending reminder nahi hai.";
      return list
        .sort((a, b) => a.dueMs - b.dueMs)
        .map((r, i) => `${i + 1}. ${r.text} (${formatIstReadable(r.dueMs)})`)
        .join("\n");
    },
  },

  delete_reminder: {
    description: "Delete a reminder matching a keyword.",
    parameters: { keyword: "string" },
    async execute(params, env) {
      const kw = String(params.keyword || "").toLowerCase().trim();
      const list = await kvGetJson(env, "reminders", []);
      const filtered = list.filter((r) => !r.text.toLowerCase().includes(kw));
      if (filtered.length === list.length) return `"${kw}" wala koi reminder nahi mila.`;
      await kvPutJson(env, "reminders", filtered);
      return "Match hone wala reminder delete kar diya.";
    },
  },

  recurring_routine: {
    description: "Manage daily/weekly repeating routines fired automatically by cron.",
    parameters: {
      action: "add | list | delete",
      text: "routine reminder text (for add)",
      time_ist: "HH:MM in 24h IST (for add, e.g. 21:00)",
      days: "daily or comma-separated mon,tue,wed,thu,fri,sat,sun",
      keyword: "string (for delete)",
    },
    async execute(params, env) {
      const action = String(params.action || "list").toLowerCase().trim();
      const routines = await kvGetJson(env, "routines", []);

      if (action === "list") {
        if (!routines.length) return "Abhi koi recurring routine set nahi hai.";
        return routines
          .map((rt, i) => `${i + 1}. ${rt.text} — ${rt.time_ist} IST (${rt.days})`)
          .join("\n");
      }

      if (action === "delete") {
        const kw = String(params.keyword || params.text || "").toLowerCase().trim();
        if (!kw) return "Kaunsa routine delete karna hai, keyword batayein.";
        const next = routines.filter((rt) => !String(rt.text || "").toLowerCase().includes(kw));
        if (next.length === routines.length) return `"${kw}" wala routine nahi mila.`;
        await kvPutJson(env, "routines", next);
        return `Routine delete kar diya ("${kw}").`;
      }

      const text = String(params.text || "").trim();
      const timeMatch = String(params.time_ist || "").trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!text || !timeMatch) {
        return "Routine add karne ke liye text aur time_ist (HH:MM, jaise 21:00) dono chahiye.";
      }
      const hh = String(Math.min(23, Math.max(0, Number(timeMatch[1])))).padStart(2, "0");
      const mm = String(Math.min(59, Math.max(0, Number(timeMatch[2])))).padStart(2, "0");
      const days = String(params.days || "daily").toLowerCase().trim() || "daily";

      routines.push({
        id: "rt_" + Date.now(),
        text,
        time_ist: `${hh}:${mm}`,
        days,
        createdAt: Date.now(),
      });
      await kvPutJson(env, "routines", routines.slice(-MAX_ROUTINES));
      return `Done! Recurring routine set: "${text}" (${hh}:${mm} IST, ${days}).`;
    },
  },

  save_note: {
    description: "Save a personal/shop note, hisaab, or rate list item.",
    parameters: { title: "string", content: "string" },
    async execute(params, env) {
      const title = String(params.title || "Note").trim();
      const content = String(params.content || "").trim();
      if (!content) return "Note mein kya save karna hai, woh batayein.";
      const notes = await kvGetJson(env, "notes", []);
      notes.push({ id: "n_" + Date.now(), title, content, updatedAt: Date.now() });
      await kvPutJson(env, "notes", notes.slice(-MAX_NOTES));
      return `Note save ho gaya: "${title}".`;
    },
  },

  get_notes: {
    description: "Search or list saved personal notes and hisaab.",
    parameters: { query: "optional string" },
    async execute(params, env) {
      const q = String(params.query || "").toLowerCase().trim();
      const notes = await kvGetJson(env, "notes", []);
      const hits = q
        ? notes.filter(
            (n) =>
              String(n.title || "").toLowerCase().includes(q) ||
              String(n.content || "").toLowerCase().includes(q)
          )
        : notes.slice(-10);
      if (hits.length) {
        return hits.map((n, i) => `${i + 1}. ${n.title}: ${n.content}`).join("\n");
      }
      const ownerId =
        env.ALLOWED_TELEGRAM_ID || (env.MITRA_KV ? await env.MITRA_KV.get("owner_chat_id") : "");
      if (ownerId) {
        const legacy = await kvGetJson(env, `notes_${ownerId}`, []);
        const legacyHits = q
          ? legacy.filter((s) => String(s).toLowerCase().includes(q))
          : legacy.slice(-10);
        if (legacyHits.length) {
          return legacyHits.map((s, i) => `${i + 1}. ${s}`).join("\n");
        }
      }
      return q ? `"${q}" par koi note nahi mila.` : "Abhi koi note saved nahi hai.";
    },
  },

  forget_fact: {
    description: "Forget a saved memory fact matching a keyword.",
    parameters: { keyword: "string" },
    async execute(params, env) {
      const kw = String(params.keyword || "").toLowerCase().trim();
      if (!kw) return "Kaunsa fact hatana hai, keyword batayein.";
      const facts = await kvGetJson(env, "facts", []);
      const next = facts.filter((f) => !factText(f).toLowerCase().includes(kw));
      if (next.length === facts.length) return `Memory mein "${kw}" se juda fact nahi mila.`;
      await kvPutJson(env, "facts", next);
      return `Memory se "${kw}" wale facts hata diye.`;
    },
  },

  fetch_knowledge: {
    description: "Answer from user's GitHub knowledge.json / markdown file.",
    parameters: { query: "string" },
    async execute(params, env) {
      if (!env.KNOWLEDGE_URL) {
        return "KNOWLEDGE_URL env variable set nahi hai. GitHub raw link add karein.";
      }
      let doc = env.MITRA_KV ? await env.MITRA_KV.get("knowledge_cache") : null;
      if (!doc) {
        const res = await fetch(env.KNOWLEDGE_URL, { headers: { "User-Agent": "Mitra-Worker" } });
        if (!res.ok) return `Knowledge file load nahi hui (HTTP ${res.status}).`;
        doc = (await res.text()).slice(0, 14000);
        if (env.MITRA_KV) {
          await env.MITRA_KV.put("knowledge_cache", doc, { expirationTtl: 600 });
        }
      }
      const q = String(params.query || "Summarize relevant details");
      return callSmartLlm(
        env,
        "groq",
        "Tum Mitra ho. Sirf diye gaye personal knowledge data se concise Hinglish mein jawab do. Agar data mein nahi hai toh seedha bolo.",
        `DATA:\n${doc}\n\nQUESTION: ${q}`,
        false
      );
    },
  },

  smart_web_reader: {
    description: "Read and summarize/extract info from any public webpage URL cleanly.",
    parameters: { url: "https URL", query: "optional question about the page" },
    async execute(params, env) {
      const targetUrl = String(params.url || "").trim();
      if (!isSafePublicUrl(targetUrl)) return "Sirf safe public http/https URL dein (localhost/private IP allowed nahi hai).";
      let content = "";
      try {
        const jinaRes = await fetch(`https://r.jina.ai/${encodeURIComponent(targetUrl)}`, {
          headers: { "User-Agent": "Mitra-Worker" },
          signal: AbortSignal.timeout(10000),
        });
        if (jinaRes.ok) content = (await jinaRes.text()).trim();
      } catch {
        // Fallback below
      }
      if (!content || content.length < 80) {
        try {
          const direct = await fetch(targetUrl, {
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: AbortSignal.timeout(10000),
          });
          if (!direct.ok) return `Page load nahi hua (HTTP ${direct.status}).`;
          const html = await direct.text();
          content = html
            .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
        } catch (err) {
          return `Webpage read error: ${String(err?.message || err)}`;
        }
      }
      const clipped = content.slice(0, 12000);
      if (!clipped) return "Is webpage par readable text nahi mila.";
      const q = String(params.query || "Key points, specs ya prices crisp Hinglish mein summarize karo.");
      return callSmartLlm(
        env,
        "groq",
        "Tum Mitra ho. Sirf diye gaye webpage text se concise, accurate Hinglish mein jawab do. No markdown tables.",
        `URL: ${targetUrl}\nCONTENT:\n${clipped}\n\nQUESTION: ${q}`,
        false
      );
    },
  },

  goal_planner: {
    description: "Create, view, update, or delete step-by-step goal checklists in KV.",
    parameters: {
      action: "create | list | complete_step | delete",
      title: "goal title (for create)",
      steps: "array of step strings (optional for create)",
      step_number: "1-based number (for complete_step)",
      keyword: "string (for delete/complete_step)",
    },
    async execute(params, env) {
      const action = String(params.action || "list").toLowerCase().trim();
      const goals = await kvGetJson(env, "goals", []);

      if (action === "list") {
        if (!goals.length) return "Abhi koi active goal checklist nahi hai.";
        return goals
          .map((g, gi) => {
            const doneCount = g.steps.filter((s) => s.done).length;
            const nextStep = g.steps.find((s) => !s.done);
            const lines = g.steps
              .map((s, si) => `  ${si + 1}. [${s.done ? "x" : " "}] ${s.text}`)
              .join("\n");
            return `${gi + 1}. **${g.title}** (${doneCount}/${g.steps.length})\n${lines}${
              nextStep ? `\n  Next: ${nextStep.text}` : "\n  Status: Complete!"
            }`;
          })
          .join("\n\n");
      }

      if (action === "create") {
        const title = String(params.title || "").trim();
        if (!title) return "Goal ka title batayein.";
        let rawSteps = Array.isArray(params.steps) ? params.steps.map((s) => String(s).trim()).filter(Boolean) : [];
        if (!rawSteps.length) {
          const genRaw = await callSmartLlm(
            env,
            "groq",
            'Return STRICT JSON: {"steps":["short step 1","short step 2","short step 3"]} with 4-6 practical steps in Hinglish.',
            `Goal: ${title}`,
            true
          );
          const parsed = extractJson(genRaw);
          if (Array.isArray(parsed?.steps)) {
            rawSteps = parsed.steps.map((s) => String(s).trim()).filter(Boolean).slice(0, 8);
          }
        }
        if (!rawSteps.length) rawSteps = ["Requirement clear karo", "Prototype banao", "Test karke launch karo"];
        goals.push({
          id: "g_" + Date.now(),
          title,
          steps: rawSteps.map((text) => ({ text, done: false })),
          updatedAt: Date.now(),
        });
        await kvPutJson(env, "goals", goals.slice(-MAX_GOALS));
        return `Goal plan save ho gaya: **${title}**\n${rawSteps
          .map((s, i) => `${i + 1}. [ ] ${s}`)
          .join("\n")}`;
      }

      if (action === "complete_step") {
        if (!goals.length) return "Koi active goal nahi hai.";
        const kw = String(params.keyword || params.title || "").toLowerCase().trim();
        const goal = kw
          ? goals.find((g) => g.title.toLowerCase().includes(kw))
          : goals[goals.length - 1];
        if (!goal) return `"${kw}" wala goal nahi mila.`;
        const idx = Math.max(1, Number(params.step_number || 1)) - 1;
        if (!goal.steps[idx]) return `Step ${idx + 1} is goal mein nahi hai.`;
        goal.steps[idx].done = true;
        goal.updatedAt = Date.now();
        await kvPutJson(env, "goals", goals);
        const nextStep = goal.steps.find((s) => !s.done);
        return `Done! "${goal.title}" ka step ${idx + 1} complete mark ho gaya.${
          nextStep ? `\nAgla step: ${nextStep.text}` : "\nBadhai! Saare steps complete ho gaye."
        }`;
      }

      if (action === "delete") {
        const kw = String(params.keyword || params.title || "").toLowerCase().trim();
        if (!kw) return "Kaunsa goal delete karna hai, keyword batayein.";
        const next = goals.filter((g) => !g.title.toLowerCase().includes(kw));
        if (next.length === goals.length) return `"${kw}" wala goal nahi mila.`;
        await kvPutJson(env, "goals", next);
        return `Goal delete kar diya ("${kw}").`;
      }

      return "Unknown goal_planner action.";
    },
  },

  page_watcher: {
    description: "Watch a public URL for content/price changes and alert on Telegram via cron.",
    parameters: {
      action: "add | list | delete",
      url: "https URL (for add)",
      label: "short name (for add)",
      keyword: "string (for delete)",
    },
    async execute(params, env) {
      const action = String(params.action || "list").toLowerCase().trim();
      const watchers = await kvGetJson(env, "watchers", []);

      if (action === "list") {
        if (!watchers.length) return "Abhi watch list khali hai.";
        return watchers
          .map(
            (w, i) =>
              `${i + 1}. **${w.label}** — ${w.url} (last checked: ${
                w.lastCheckedMs ? formatIstReadable(w.lastCheckedMs) : "pending"
              })`
          )
          .join("\n");
      }

      if (action === "delete") {
        const kw = String(params.keyword || params.label || params.url || "").toLowerCase().trim();
        if (!kw) return "Kaunsa watcher hatana hai, label ya URL batayein.";
        const next = watchers.filter(
          (w) =>
            !String(w.label || "").toLowerCase().includes(kw) &&
            !String(w.url || "").toLowerCase().includes(kw)
        );
        if (next.length === watchers.length) return `"${kw}" wala watcher nahi mila.`;
        await kvPutJson(env, "watchers", next);
        return `Watcher delete kar diya ("${kw}").`;
      }

      const url = String(params.url || "").trim();
      if (!isSafePublicUrl(url)) return "Sirf safe public http/https URL dein (localhost/private IP allowed nahi hai).";
      const label = String(params.label || url.replace(/^https?:\/\//i, "").slice(0, 32)).trim();
      let initialHash = "";
      try {
        initialHash = await fetchPageHash(url);
      } catch {
        initialHash = "";
      }
      watchers.push({
        id: "w_" + Date.now(),
        url,
        label,
        lastHash: initialHash,
        lastCheckedMs: initialHash ? Date.now() : 0,
      });
      await kvPutJson(env, "watchers", watchers.slice(-MAX_WATCHERS));
      return `Watch list mein add ho gaya: **${label}**\nChange aate hi Telegram alert milega.`;
    },
  },

  github_repo_radar: {
    description: "Inspect NobalTools GitHub repos, latest commits, or latest release.",
    parameters: { repo: "optional repo name or owner/repo" },
    async execute(params) {
      const rawRepo = String(params.repo || "").trim();
      const headers = { "User-Agent": "Mitra-Worker", Accept: "application/vnd.github+json" };
      try {
        if (!rawRepo) {
          const res = await fetch(
            "https://api.github.com/users/NobalTools/repos?sort=updated&per_page=8",
            { headers, signal: AbortSignal.timeout(10000) }
          );
          if (!res.ok) return `GitHub API error (HTTP ${res.status}).`;
          const repos = await res.json();
          if (!Array.isArray(repos) || !repos.length) return "Koi public repo nahi mila.";
          return repos
            .map(
              (r, i) =>
                `${i + 1}. **${r.name}** — updated ${String(r.pushed_at || "").slice(0, 10)}${
                  r.language ? ` (${r.language})` : ""
                }`
            )
            .join("\n");
        }
        const fullRepo = rawRepo.includes("/") ? rawRepo : `NobalTools/${rawRepo}`;
        const [commitsRes, relRes] = await Promise.all([
          fetch(`https://api.github.com/repos/${fullRepo}/commits?per_page=5`, {
            headers,
            signal: AbortSignal.timeout(10000),
          }),
          fetch(`https://api.github.com/repos/${fullRepo}/releases/latest`, {
            headers,
            signal: AbortSignal.timeout(10000),
          }).catch(() => null),
        ]);
        if (!commitsRes.ok) {
          return `Repo "${fullRepo}" fetch nahi hua (HTTP ${commitsRes.status}). Private repo ho sakta hai.`;
        }
        const commits = await commitsRes.json();
        const lines = (Array.isArray(commits) ? commits : []).map(
          (c, i) =>
            `${i + 1}. ${String(c.sha || "").slice(0, 7)} — ${String(
              c.commit?.message || ""
            )
              .split("\n")[0]
              .slice(0, 72)} (${String(c.commit?.author?.date || "").slice(0, 10)})`
        );
        let relLine = "Latest release: none";
        if (relRes && relRes.ok) {
          const rel = await relRes.json();
          if (rel?.tag_name) relLine = `Latest release: ${rel.tag_name} (${rel.html_url || ""})`;
        }
        return `**${fullRepo}** recent commits:\n${lines.join("\n") || "(none)"}\n${relLine}`;
      } catch (err) {
        return `GitHub radar error: ${String(err?.message || err)}`;
      }
    },
  },

  open_photopea: {
    description: "Open Photopea web photo editor.",
    parameters: { note: "optional string" },
    async execute(_params, _env, channel) {
      const url = "https://www.photopea.com/";
      if (channel === "lax") {
        return {
          reply: "Photopea khol raha hoon.",
          action: "open_url",
          url,
        };
      }
      return `Photopea open karne ke liye link: ${url}`;
    },
  },

  get_latest_apk: {
    description: "Get the latest GitHub Actions APK build status and link.",
    parameters: {},
    async execute(_params, env) {
      const info = await kvGetJson(env, "latest_apk", null);
      if (!info) return "Abhi tak koi GitHub APK build notification receive nahi hua hai.";
      return `Latest build (${info.repo || "repo"}): ${info.status || "unknown"}\nTime: ${formatIstReadable(info.time || Date.now())}\nLink: ${info.url || "N/A"}`;
    },
  },

  gst_margin_calc: {
    description: "Deterministic Indian GST (inclusive/exclusive), discount, profit margin, and simple EMI calculator.",
    parameters: {
      mode: "gst_add | gst_remove | margin | discount | emi",
      amount: "number (INR)",
      rate: "percent (e.g. 18 for GST/discount/margin, or annual interest rate for emi)",
      cost: "cost price for margin mode (optional)",
      months: "tenure in months for emi mode (optional)",
    },
    async execute(params) {
      const mode = String(params.mode || "gst_add").toLowerCase().trim();
      const amount = Number(params.amount || 0);
      const rate = Number(params.rate ?? 18);
      if (!Number.isFinite(amount) || amount <= 0) return "Valid positive INR amount batayein.";
      const fmt = (n) => `₹${(Math.round(n * 100) / 100).toLocaleString("en-IN")}`;
      if (mode === "gst_add") {
        const gst = (amount * rate) / 100;
        return `Base: ${fmt(amount)} | GST (${rate}%): ${fmt(gst)} | Final Total: ${fmt(amount + gst)}`;
      }
      if (mode === "gst_remove") {
        const base = amount / (1 + rate / 100);
        const gst = amount - base;
        return `Gross: ${fmt(amount)} | Base Price: ${fmt(base)} | Included GST (${rate}%): ${fmt(gst)}`;
      }
      if (mode === "discount") {
        const off = (amount * rate) / 100;
        return `MRP: ${fmt(amount)} | Discount (${rate}%): -${fmt(off)} | Net Price: ${fmt(amount - off)}`;
      }
      if (mode === "margin") {
        const cost = Number(params.cost || 0);
        if (!Number.isFinite(cost) || cost <= 0) return "Margin nikalne ke liye valid cost aur selling amount dein.";
        const profit = amount - cost;
        const pctOnCost = (profit / cost) * 100;
        const pctOnSale = (profit / amount) * 100;
        return `Cost: ${fmt(cost)} | Sell: ${fmt(amount)} | Profit: ${fmt(profit)} (Markup: ${pctOnCost.toFixed(1)}%, Margin: ${pctOnSale.toFixed(1)}%)`;
      }
      if (mode === "emi") {
        const months = Math.max(1, Math.round(Number(params.months || 12)));
        const r = rate / 12 / 100;
        const emi = r > 0 ? (amount * r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1) : amount / months;
        const total = emi * months;
        return `Loan: ${fmt(amount)} (${rate}% p.a., ${months} mo) | EMI: ${fmt(emi)}/mo | Total Interest: ${fmt(total - amount)}`;
      }
      return "Supported modes: gst_add, gst_remove, discount, margin, emi.";
    },
  },

  recall_all: {
    description: "Hybrid BM25+recency search across saved memory facts, notes, projects, goals, and reminders.",
    parameters: { query: "string" },
    async execute(params, env) {
      const q = String(params.query || "").trim();
      if (!q) return "Kya search karna hai, keyword batayein.";
      const [facts, notes, reminders, goals] = await Promise.all([
        kvGetJson(env, "facts", []),
        kvGetJson(env, "notes", []),
        kvGetJson(env, "reminders", []),
        kvGetJson(env, "goals", []),
      ]);
      const ownerId =
        env.ALLOWED_TELEGRAM_ID || (env.MITRA_KV ? await env.MITRA_KV.get("owner_chat_id") : "");
      const projects = ownerId ? await kvGetJson(env, `proj_${ownerId}`, {}) : {};
      const pool = [
        ...facts.map((f) => ({ kind: "Fact", text: factText(f), ts: factTs(f) })),
        ...notes.map((n) => ({ kind: "Note", text: `${n.title}: ${n.content}`, ts: n.updatedAt || 0 })),
        ...reminders.map((r) => ({ kind: "Reminder", text: `${r.text} (${formatIstReadable(r.dueMs)})`, ts: r.createdAt || 0 })),
        ...goals.map((g) => ({ kind: "Goal", text: `${g.title}: ${(g.steps || []).map((s) => s.text).join("; ")}`, ts: g.updatedAt || 0 })),
        ...Object.entries(projects).map(([k, v]) => ({ kind: "Project", text: `${k}: ${v}`, ts: Date.now() })),
      ];
      const top = rankMemories(pool, q, 6);
      if (!top.length) return `"${q}" ke liye memory/notes/projects mein kuch nahi mila.`;
      return top.map((item, i) => `${i + 1}. [${item.kind}] ${item.text}`).join("\n");
    },
  },

  draft_whatsapp_link: {
    description: "Draft a polite Hinglish WhatsApp business message with a manual click-to-send wa.me link (never auto-sends).",
    parameters: { phone: "optional phone digits (Indian 10-digit or with 91)", message: "message text" },
    async execute(params) {
      const msg = String(params.message || "").trim();
      if (!msg) return "WhatsApp message text batayein.";
      let digits = String(params.phone || "").replace(/\D/g, "");
      if (digits.length === 10) digits = "91" + digits;
      const link = digits.length >= 11
        ? `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`
        : `https://wa.me/?text=${encodeURIComponent(msg)}`;
      return `Draft ready (manual tap karke hi send hoga):\n"${msg}"\nSend Link: ${link}`;
    },
  },

  live_weather: {
    description: "Get live weather, temperature, rain chance, and forecast for any Indian or global city (free Open-Meteo API).",
    parameters: { city: "city name (e.g. Mumbai, Jaipur, Surat, Delhi)" },
    async execute(params) {
      const city = String(params.city || "Mumbai").trim() || "Mumbai";
      try {
        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (!geoRes.ok) return `Weather city search fail hua (${geoRes.status}).`;
        const geo = await geoRes.json();
        const loc = geo?.results?.[0];
        if (!loc) return `"${city}" city nahi mili — sahi spelling batayein.`;
        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia/Kolkata&forecast_days=1`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (!wxRes.ok) return `Weather data load nahi hua (${wxRes.status}).`;
        const wx = await wxRes.json();
        const cur = wx?.current || {};
        const daily = wx?.daily || {};
        const code = Number(cur.weather_code ?? -1);
        const desc =
          code === 0 ? "Saaf aasmaan"
          : code <= 3 ? "Halke baadal"
          : code <= 48 ? "Dhundh/Fog"
          : code <= 67 ? "Baarish"
          : code <= 77 ? "Barf"
          : code <= 82 ? "Tez baarish"
          : code >= 95 ? "Aandhi-toofan"
          : "Normal mausam";
        const hi = daily.temperature_2m_max?.[0] ?? "-";
        const lo = daily.temperature_2m_min?.[0] ?? "-";
        const rain = daily.precipitation_probability_max?.[0] ?? 0;
        return `${loc.name}${loc.admin1 ? ", " + loc.admin1 : ""}: ${cur.temperature_2m}°C (${desc}), feels ${cur.apparent_temperature}°C. Aaj High ${hi}°C / Low ${lo}°C, rain chance ${rain}%, humidity ${cur.relative_humidity_2m}%, wind ${cur.wind_speed_10m} km/h.`;
      } catch (err) {
        return `Weather fetch error: ${String(err?.message || err)}`;
      }
    },
  },

  live_news_india: {
    description: "Fetch top 4 live India breaking news headlines in Hindi (or by topic: tech, business, cricket, finance, bollywood).",
    parameters: { topic: "optional topic keyword (leave empty for top India Hindi news)" },
    async execute(params) {
      const topic = String(params.topic || "").trim();
      const rssUrl = topic
        ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=hi&gl=IN&ceid=IN:hi`
        : "https://news.google.com/rss?hl=hi&gl=IN&ceid=IN:hi";
      try {
        const res = await fetch(rssUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (Mitra-Worker)" },
          signal: AbortSignal.timeout(9000),
        });
        if (!res.ok) return `News feed load nahi hua (HTTP ${res.status}).`;
        const xml = await res.text();
        const items = [];
        const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
        let m;
        while ((m = itemRegex.exec(xml)) !== null && items.length < 4) {
          const titleM = m[1].match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
          if (!titleM) continue;
          const clean = titleM[1]
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&apos;|&#x27;/g, "'")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/\s+-\s+[^-]{2,50}$/, "")
            .replace(/\s+/g, " ")
            .trim();
          if (clean) items.push(clean);
        }
        if (!items.length) return "अभी कोई मैचिंग न्यूज़ हेडलाइन नहीं मिली।";
        const header = topic ? `${topic} की ताज़ा खबरें:` : "आज की ताज़ा खबरें:";
        return `${header}\n` + items.map((t, i) => `${i + 1}. ${t}`).join("\n");
      } catch (err) {
        return `News fetch error: ${String(err?.message || err)}`;
      }
    },
  },

  currency_converter: {
    description: "Convert currency live (USD, AED, EUR, GBP, CNY, etc. to INR or any currency).",
    parameters: { amount: "number (default 1)", from: "3-letter code (default USD)", to: "3-letter code (default INR)" },
    async execute(params) {
      const amount = Number(params.amount || 1);
      const from = String(params.from || "USD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "USD";
      const to = String(params.to || "INR").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "INR";
      if (!Number.isFinite(amount) || amount <= 0) return "Valid positive amount dein.";
      const cacheKey = `https://fx-cache.mitra.internal/${from}`;
      let rates = null;
      try {
        const hit = await caches.default.match(cacheKey);
        if (hit) rates = (await hit.json())?.rates || null;
      } catch {
        rates = null;
      }
      if (!rates) {
        try {
          const res = await fetch(`https://open.er-api.com/v6/latest/${from}`, {
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) return `Currency rate fetch fail hua (HTTP ${res.status}).`;
          const data = await res.json();
          rates = data?.rates || null;
          if (rates) {
            await caches.default.put(
              cacheKey,
              new Response(JSON.stringify({ rates }), {
                headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
              })
            );
          }
        } catch (err) {
          return `Currency error: ${String(err?.message || err)}`;
        }
      }
      const rate = rates?.[to];
      if (!rate) return `${from} se ${to} ka rate nahi mila.`;
      const total = Math.round(amount * rate * 100) / 100;
      return `${amount} ${from} = ${total.toLocaleString("en-IN")} ${to} (1 ${from} = ${Number(rate).toFixed(2)} ${to}).`;
    },
  },

  youtube_video_summary: {
    description: "Summarize a public YouTube video link (title, channel, and key takeaways in Hinglish).",
    parameters: { url: "YouTube video URL (youtube.com or youtu.be)" },
    async execute(params, env) {
      const targetUrl = String(params.url || "").trim();
      if (!isSafePublicUrl(targetUrl) || !/(youtube\.com|youtu\.be)/i.test(targetUrl)) {
        return "Valid public YouTube URL dein (youtube.com ya youtu.be).";
      }
      let title = "";
      let author = "";
      let pageText = "";
      try {
        const oe = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`, {
          signal: AbortSignal.timeout(8000),
        });
        if (oe.ok) {
          const meta = await oe.json();
          title = String(meta?.title || "");
          author = String(meta?.author_name || "");
        }
      } catch {
        // continue to reader
      }
      try {
        const jr = await fetch(`https://r.jina.ai/${encodeURIComponent(targetUrl)}`, {
          headers: { "User-Agent": "Mitra-Worker" },
          signal: AbortSignal.timeout(10000),
        });
        if (jr.ok) pageText = (await jr.text()).slice(0, 10000);
      } catch {
        pageText = "";
      }
      if (!title && !pageText) return "YouTube video details abhi fetch nahi ho payin.";
      const sys = "Tum Mitra ho. Diye gaye YouTube video metadata/content se 3-5 crisp Hinglish bullet takeaways do. Agar transcript missing ho toh title/description ke hisab se honestly batao.";
      const prompt = `Title: ${title}\nChannel: ${author}\nURL: ${targetUrl}\nPage:\n${pageText}`;
      return callSmartLlm(env, "groq", sys, prompt, false);
    },
  },

  smart_translate_polish: {
    description: "Translate or rewrite text into professional English, crisp Hinglish, Hindi, polite short reply, or email.",
    parameters: {
      text: "text to translate or polish",
      mode: "english_pro | hinglish | hindi | short_reply | email",
    },
    async execute(params, env) {
      const text = String(params.text || "").trim();
      if (!text) return "Translate/polish karne ke liye text dein.";
      const mode = String(params.mode || "english_pro").toLowerCase().trim();
      const instructions = {
        english_pro: "Rewrite/translate clearly into crisp, polite, natural professional English.",
        hinglish: "Translate/rewrite into natural, friendly, short Hinglish (Roman Hindi).",
        hindi: "Translate cleanly into simple, natural Hindi (Devanagari).",
        short_reply: "Draft a crisp 1-2 line polite reply ready to send on WhatsApp/SMS.",
        email: "Rewrite into a clean short professional email with Subject line + concise body.",
      };
      const sys = instructions[mode] || instructions.english_pro;
      return callSmartLlm(env, "groq", sys + " Return only the final text, no extra chatter.", text.slice(0, 3000), false);
    },
  },

  save_workflow: {
    description: "Save a reusable multi-step autonomous workflow/macro (name, goal/instructions, optional app package or url).",
    parameters: { name: "short workflow name", goal: "exact steps/goal to execute", url: "optional public https url", package_name: "optional android package name" },
    async execute(params, env) {
      const name = String(params.name || "").trim().toLowerCase().replace(/[^a-z0-9\s_-]/g, "").replace(/\s+/g, "_").slice(0, 40);
      const goal = String(params.goal || "").trim().slice(0, 600);
      const url = String(params.url || "").trim();
      const pkg = String(params.package_name || "").trim();
      if (!name || !goal) return "Workflow save karne ke liye name aur goal dono dein.";
      if (url && !isSafePublicUrl(url)) return "Sirf valid public http/https URL save ho sakta hai.";
      const workflows = await kvGetJson(env, "workflows", {});
      workflows[name] = { name, goal, url, package_name: pkg, ts: Date.now() };
      const keys = Object.keys(workflows);
      if (keys.length > 30) {
        keys.sort((a, b) => (workflows[a].ts || 0) - (workflows[b].ts || 0));
        delete workflows[keys[0]];
      }
      await kvPutJson(env, "workflows", workflows);
      return `Workflow "${name}" save ho gaya. Kabhi bhi "${name} chalao" bol kar run kar sakte ho.`;
    },
  },

  list_workflows: {
    description: "List all saved autonomous workflows/macros.",
    parameters: {},
    async execute(_params, env) {
      const workflows = await kvGetJson(env, "workflows", {});
      const list = Object.values(workflows);
      if (!list.length) return "Abhi koi workflow save nahi hai. Bolo: 'subah brief workflow save karo'.";
      return "Saved Workflows:\n" + list.map((w, i) => `${i + 1}. ${w.name}: ${w.goal}`).join("\n");
    },
  },

  delete_workflow: {
    description: "Delete a saved autonomous workflow by name.",
    parameters: { name: "workflow name to delete" },
    async execute(params, env) {
      const name = String(params.name || "").trim().toLowerCase().replace(/\s+/g, "_");
      const workflows = await kvGetJson(env, "workflows", {});
      const key = Object.keys(workflows).find((k) => k === name || k.includes(name));
      if (!key) return `"${name}" naam ka workflow nahi mila.`;
      delete workflows[key];
      await kvPutJson(env, "workflows", workflows);
      return `Workflow "${key}" delete kar diya.`;
    },
  },

  run_workflow: {
    description: "Run a saved autonomous workflow/macro by name.",
    parameters: { name: "workflow name to run" },
    async execute(params, env, channel) {
      const raw = String(params.name || "").trim().toLowerCase().replace(/\s+/g, "_");
      const workflows = await kvGetJson(env, "workflows", {});
      const key = Object.keys(workflows).find((k) => k === raw || k.includes(raw) || raw.includes(k));
      if (!key) return `"${raw}" naam ka workflow nahi mila. 'list workflows' bolkar check karo.`;
      const wf = workflows[key];
      if (channel === "lax" && wf.url && isSafePublicUrl(wf.url)) {
        return { reply: `${wf.name} chala raha hoon.`, action: "open_url_and_act", url: wf.url, target_text: wf.goal, continue_loop: true };
      }
      if (channel === "lax" && wf.package_name) {
        return { reply: `${wf.name} chala raha hoon.`, action: "open_app_and_act", package_name: wf.package_name, target_text: wf.name, text: wf.goal, continue_loop: true };
      }
      const sys = "Tum Mitra autonomous executor ho. Diye gaye workflow goal ko crisp, helpful Hindi/Hinglish points mein execute/guide karo.";
      return callSmartLlm(env, "gemini", sys, `Workflow: ${wf.name}\nGoal: ${wf.goal}`, false, true);
    },
  },

  deep_research: {
    description: "Perform live multi-source web research using DuckDuckGo HTML Lite, Hindi Google News RSS, optional Jina Reader, and Gemini synthesis.",
    parameters: { query: "research question or topic", read_top_url: "optional true/false to fetch top page via Jina" },
    async execute(params, env) {
      const query = String(params.query || "").trim();
      if (!query) return "Research karne ke liye topic ya sawaal dein.";
      const snippets = [];
      let topUrl = "";

      // 1) DuckDuckGo HTML Lite
      try {
        const ddg = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; MitraResearch/1.0)" },
          signal: AbortSignal.timeout(8000),
        });
        if (ddg.ok) {
          const html = await ddg.text();
          const linkRe = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
          let lm;
          while ((lm = linkRe.exec(html)) !== null && snippets.length < 4) {
            let href = lm[1].replace(/&amp;/g, "&");
            const uddgM = href.match(/uddg=([^&]+)/);
            if (uddgM) href = decodeURIComponent(uddgM[1]);
            const title = lm[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
            if (!topUrl && isSafePublicUrl(href)) topUrl = href;
            if (title) snippets.push(`Web: ${title} (${href})`);
          }
          const snipRe = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
          let sm;
          let si = 0;
          while ((sm = snipRe.exec(html)) !== null && si < 4) {
            const st = sm[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
            if (st) snippets.push(`Snippet: ${st}`);
            si++;
          }
        }
      } catch {
        // continue with news RSS
      }

      // 2) Google News Hindi RSS
      try {
        const rss = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=hi&gl=IN&ceid=IN:hi`, {
          headers: { "User-Agent": "Mozilla/5.0 (Mitra-Worker)" },
          signal: AbortSignal.timeout(7000),
        });
        if (rss.ok) {
          const xml = await rss.text();
          const itemRe = /<item>([\s\S]*?)<\/item>/gi;
          let im;
          let ni = 0;
          while ((im = itemRe.exec(xml)) !== null && ni < 3) {
            const tm = im[1].match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
            if (tm) {
              const t = tm[1].replace(/&amp;/g, "&").replace(/\s+-\s+[^-]{2,40}$/, "").trim();
              if (t) snippets.push(`News(HI): ${t}`);
              ni++;
            }
          }
        }
      } catch {
        // continue
      }

      // 3) Optional SSRF-safe Jina Reader on top result
      let pageBody = "";
      if (params.read_top_url !== false && topUrl && isSafePublicUrl(topUrl)) {
        try {
          const jr = await fetch(`https://r.jina.ai/${encodeURIComponent(topUrl)}`, {
            headers: { "User-Agent": "Mitra-Worker" },
            signal: AbortSignal.timeout(8000),
          });
          if (jr.ok) pageBody = (await jr.text()).slice(0, 4000);
        } catch {
          pageBody = "";
        }
      }

      if (!snippets.length && !pageBody) {
        return callSmartLlm(
          env,
          "gemini",
          "Tum Mitra ho. Short, natural Indian Hindi/Hinglish mein accurate summary do (max 4 bullets).",
          `Research query: ${query}`,
          false,
          true
        );
      }

      const sys = "Tum Mitra Deep Research Engine ho. Sirf diye gaye live snippets/page content ke basis par 3-5 crisp, practical Indian Hindi/Hinglish bullet points do (no markdown tables, no fake numbers).";
      const prompt = `Query: ${query}\n\nSources:\n${snippets.join("\n")}\n${pageBody ? "\nTop Page Extract:\n" + pageBody : ""}`;
      return callSmartLlm(env, "gemini", sys, prompt, false, false);
    },
  },

  send_to_telegram: {
    description: "Send a note, link, research summary, or message directly to the owner's Telegram chat.",
    parameters: { text: "content to send to Telegram" },
    async execute(params, env) {
      const content = String(params.text || "").trim().slice(0, 3500);
      if (!content) return "Telegram par bhejne ke liye text khali hai.";
      const chatId = env.ALLOWED_TELEGRAM_ID || (env.MITRA_KV ? await env.MITRA_KV.get("owner_chat_id") : "");
      if (!chatId) return "Telegram chat ID configure nahi hai.";
      const ok = await sendTelegram(env, chatId, `📩 **Lax se Message:**\n${content}`, true);
      return ok ? "Telegram par bhej diya." : "Telegram send fail hua.";
    },
  },
};

// -------------------- WORKER ENTRYPOINTS --------------------
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if ((path === "/health" || path === "/") && request.method === "GET") {
        const customSkills = await getPromptSkills(env);
        return jsonRes({
          ok: true,
          service: "mitra-5in1",
          time_ist: getIstNowString(),
          models: {
            groq: env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
            gemini: env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
          },
          configured: {
            kv: Boolean(env.MITRA_KV),
            groq: Boolean(env.GROQ_API_KEY),
            gemini: Boolean(env.GEMINI_API_KEY),
            telegram: Boolean(env.TELEGRAM_BOT_TOKEN),
            lax_api_key: Boolean(env.LAX_API_KEY),
            allowed_telegram_id: Boolean(env.ALLOWED_TELEGRAM_ID),
            telegram_secret: Boolean(env.TELEGRAM_SECRET),
            knowledge_url: Boolean(env.KNOWLEDGE_URL),
            github_webhook_secret: Boolean(env.GITHUB_WEBHOOK_SECRET),
            freellm: Boolean(env.OPUS_BASE_URL && env.OPUS_API_KEY),
            workers_ai: Boolean(env.AI),
          },
          skills: Object.keys(TOOLS),
          prompt_skills: Object.keys(customSkills),
        });
      }

      if (path === "/crash-report" && request.method === "POST") {
        if (!(await isAuthorizedLaxAsync(request, env))) {
          return jsonRes({ ok: false, error: "Unauthorized" }, 401);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonRes({ ok: false, error: "Invalid JSON" }, 400);
        }
        const scrub = (val) =>
          String(val || "")
            .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]")
            .replace(/gsk_[0-9A-Za-z_-]{15,}/g, "[REDACTED_KEY]")
            .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
            .replace(/ghp_\S+/g, "[REDACTED_GH]")
            .replace(/github_pat_\S+/g, "[REDACTED_GH]");
        const record = {
          id: "crash_" + Date.now(),
          time_ist: getIstNowString(),
          app_version: scrub(body.app_version).slice(0, 40),
          version_code: Number(body.version_code) || 0,
          android_sdk: Number(body.android_sdk) || 0,
          android_release: scrub(body.android_release).slice(0, 20),
          device: scrub(body.device).slice(0, 120),
          thread: scrub(body.thread).slice(0, 80),
          source: scrub(body.source).slice(0, 100),
          summary: scrub(body.summary).slice(0, 500),
          stack_trace: scrub(body.stack_trace).slice(0, 3500),
        };
        if (env.MITRA_KV) {
          await kvPutJson(env, "last_crash_report", record);
          const history = await kvGetJson(env, "crash_history", []);
          const next = [...(Array.isArray(history) ? history : []), record].slice(-10);
          await kvPutJson(env, "crash_history", next);
        }
        const targetChatId =
          env.ALLOWED_TELEGRAM_ID ||
          (env.MITRA_KV ? await env.MITRA_KV.get("owner_chat_id") : "");
        if (targetChatId) {
          const tracePreview = record.stack_trace.slice(0, 1500);
          const alertText =
            `🚨 Lax AI Crash Report (${record.id})\n` +
            `Version: ${record.app_version} (Build ${record.version_code})\n` +
            `Device: ${record.device} | Android ${record.android_release} (SDK ${record.android_sdk})\n` +
            `Source: ${record.source} | Thread: ${record.thread}\n` +
            `Time (IST): ${record.time_ist}\n\n` +
            `Error: ${record.summary}\n\n` +
            `Stack Trace:\n${tracePreview}`;
          await sendTelegram(env, targetChatId, alertText, false);
        }
        return jsonRes({ ok: true, id: record.id, alerted: Boolean(targetChatId) });
      }

      if (path === "/crash-report" && request.method === "GET") {
        if (!(await isAuthorizedLaxAsync(request, env))) {
          return jsonRes({ ok: false, error: "Unauthorized" }, 401);
        }
        return jsonRes({
          ok: true,
          latest: await kvGetJson(env, "last_crash_report", null),
          history: await kvGetJson(env, "crash_history", []),
        });
      }

      if (path === "/models-check" && request.method === "GET") {
        if (!(await isAuthorizedLaxAsync(request, env))) {
          return jsonRes({ ok: false, error: "Unauthorized" }, 401);
        }
        const out = { groq_models: [], gemini_models: [], errors: {} };
        if (env.GROQ_API_KEY) {
          try {
            const r = await fetch("https://api.groq.com/openai/v1/models", {
              headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
              signal: AbortSignal.timeout(10000),
            });
            const d = await r.json();
            out.groq_models = (d.data || []).map((m) => m.id).sort();
          } catch (e) {
            out.errors.groq = String(e?.message || e);
          }
        }
        if (env.GEMINI_API_KEY) {
          try {
            const r = await fetch(
              "https://generativelanguage.googleapis.com/v1beta/models",
              {
                headers: { "x-goog-api-key": env.GEMINI_API_KEY },
                signal: AbortSignal.timeout(10000),
              }
            );
            const d = await r.json();
            out.gemini_models = (d.models || [])
              .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
              .map((m) => String(m.name || "").replace(/^models\//, ""))
              .filter((id) => /gemini|gemma/i.test(id));
          } catch (e) {
            out.errors.gemini = String(e?.message || e);
          }
        }
        return jsonRes({ ok: true, ...out });
      }

      if (path === "/setup-webhook" && request.method === "POST") {
        if (!(await isAuthorizedLaxAsync(request, env))) {
          return jsonRes({ ok: false, error: "Unauthorized" }, 401);
        }
        if (!env.TELEGRAM_BOT_TOKEN) {
          return jsonRes({ ok: false, error: "TELEGRAM_BOT_TOKEN missing" }, 400);
        }
        const webhookUrl = `${url.origin}/telegram`;
        const payload = {
          url: webhookUrl,
          allowed_updates: ["message", "edited_message", "callback_query"],
        };
        if (env.TELEGRAM_SECRET) payload.secret_token = env.TELEGRAM_SECRET;
        const tgRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const tgData = await tgRes.json();
        return jsonRes({ ok: Boolean(tgData.ok), webhook_url: webhookUrl, telegram: tgData });
      }

      if (path === "/telegram" && request.method === "POST") {
        if (env.TELEGRAM_SECRET) {
          const got = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
          if (!(await timingSafeEqualHash(got, env.TELEGRAM_SECRET))) {
            return new Response("Forbidden", { status: 403 });
          }
        }
        let update;
        try {
          update = await request.json();
        } catch {
          return jsonRes({ ok: false, error: "Invalid JSON" }, 400);
        }

        // Speaker button callback handler
        if (update.callback_query) {
          const cq = update.callback_query;
          const fromId = cq.from?.id;
          if (env.ALLOWED_TELEGRAM_ID && String(fromId) !== String(env.ALLOWED_TELEGRAM_ID)) {
            return new Response("ok");
          }
          ctx.waitUntil(handleCallbackQuery(env, cq));
          return new Response("ok");
        }

        const msg = update.message || update.edited_message;
        const chatId = msg?.chat?.id;
        const fromId = msg?.from?.id;
        const hasPayload = Boolean(
          msg && (msg.text || msg.caption || msg.voice?.file_id || msg.photo?.length || msg.document?.file_id)
        );

        if (chatId && hasPayload) {
          if (env.ALLOWED_TELEGRAM_ID && String(fromId) !== String(env.ALLOWED_TELEGRAM_ID)) {
            return new Response("ok");
          }
          ctx.waitUntil(handleTelegramUpdate(env, ctx, msg));
        }
        return new Response("ok");
      }

      if (path === "/lax" && request.method === "POST") {
        if (!(await isAuthorizedLaxAsync(request, env))) {
          return jsonRes({ ok: false, error: "Unauthorized" }, 401);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonRes({ ok: false, reply: "Invalid JSON payload." }, 400);
        }
        const message = String(body.message || "").trim();
        const uiTree = Array.isArray(body.ui_tree) ? body.ui_tree : [];
        const screenImageB64 = typeof body.screen_image_b64 === "string" ? body.screen_image_b64 : "";

        if (!message) {
          return jsonRes({ ok: false, reply: "Command khali tha." }, 400);
        }

        if (uiTree.length > 0 || screenImageB64.length > 100) {
          const step = await planUiStep(env, message, uiTree, body.step || 1, {
            pkg: String(body.pkg || ""),
            history: Array.isArray(body.history) ? body.history.slice(-8) : [],
            stuckWarning: String(body.stuck_warning || ""),
            screenImageB64,
            screenChanged: body.screen_changed !== false,
            subgoal: String(body.subgoal || ""),
            lastActionOk: body.last_action_ok !== false,
            agentNotes: Array.isArray(body.agent_notes) ? body.agent_notes.slice(-6) : [],
            screenW: Number(body.screen_w || 0),
            screenH: Number(body.screen_h || 0),
          });
          return jsonRes({ ok: true, route: "ui_step", ...step });
        }

        const result = await processCommand(env, ctx, message, "lax");
        return jsonRes({ ok: true, ...result });
      }

      if (path === "/tts" && request.method === "POST") {
        if (!(await isAuthorizedLaxAsync(request, env))) {
          return jsonRes({ ok: false, error: "Unauthorized" }, 401);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonRes({ ok: false, error: "Invalid JSON" }, 400);
        }
        const text = String(body.text || "").trim();
        const voiceStyle = String(body.voice || "").trim();
        if (!text) return jsonRes({ ok: false, error: "Empty text" }, 400);
        const ttsOut = await synthesizeGeminiWav(env, text, voiceStyle);
        if (!ttsOut || !ttsOut.bytes) return jsonRes({ ok: false, error: "Gemini TTS unavailable" }, 502);
        return new Response(ttsOut.bytes, {
          status: 200,
          headers: {
            "Content-Type": "audio/wav",
            "Cache-Control": "no-store",
            "X-TTS-Cache": ttsOut.cacheStatus || "MISS",
          },
        });
      }

      if (path === "/github-webhook" && request.method === "POST") {
        return handleGithubWebhook(request, env);
      }

      if (path === "/cron-test" && request.method === "POST") {
        if (!(await isAuthorizedLaxAsync(request, env))) {
          return jsonRes({ ok: false, error: "Unauthorized" }, 401);
        }
        const count = await runScheduled(env);
        return jsonRes({ ok: true, sent_reminders: count });
      }

      return jsonRes({ ok: false, error: "Not found" }, 404);
    } catch (err) {
      return jsonRes({ ok: false, error: String(err?.message || err) }, 500);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  },
};

// -------------------- ZERO-LLM INSTANT FAST-PATH --------------------
async function tryInstantFastPath(env, userText, channel) {
  const low = String(userText || "").trim().toLowerCase().replace(/[.!?।]+$/g, "").trim();
  if (!low || low.length > 64) return null;

  // Deterministic safety block for piracy/CAPTCHA bypass requests
  if (/(pirat|torrent|cracked apk|mod apk|captcha bypass|turnstile bypass|bypass captcha)/i.test(low)) {
    return {
      route: "safety_refusal",
      reply: "Main piracy/mod APK ya CAPTCHA bypass nahi kar sakta. Official apps (YouTube, JioHotstar, Netflix, Prime Video, Play Store) ke liye madad kar sakta hoon.",
      action: "none",
    };
  }

  if (/\bphotopea\b/.test(low) && !/(kaise|kya|review|price|vs|error|alternative|download|apk|tutorial|login|free)/i.test(low)) {
    const out = await TOOLS.open_photopea.execute({}, env, channel);
    return typeof out === "object"
      ? { route: "fast_path", reply: out.reply, action: out.action, url: out.url }
      : { route: "fast_path", reply: String(out), action: "none" };
  }

  if (/(latest apk|apk status|build status|latest build)/i.test(low) && !/(whatsapp|instagram|youtube|mod|chrome|telegram|download\s+\w+\s+apk)/i.test(low)) {
    return { route: "fast_path", reply: await TOOLS.get_latest_apk.execute({}, env, channel), action: "none" };
  }

  // Zero-LLM Live News fast-path (Hindi/Hinglish)
  if (/^(aaj ki news|top news|breaking news|india news|latest news|news batao|khabar batao|आज की न्यूज़|ताज़ा खबरें|ताजा खबरें)$/i.test(low)) {
    return { route: "fast_path", reply: await TOOLS.live_news_india.execute({}, env, channel), action: "none" };
  }

  // Zero-LLM workflow runner shortcut: "<name> chalao" / "run <name>"
  const wfMatch = low.match(/^(?:run\s+([a-z0-9_\s]{2,30})|([a-z0-9_\s]{2,30})\s+chalao)$/i);
  if (wfMatch) {
    const wfName = String(wfMatch[1] || wfMatch[2] || "").replace(/\b(workflow|macro|ko|please)\b/gi, "").trim();
    if (wfName) {
      const workflows = await kvGetJson(env, "workflows", {});
      const rawKey = wfName.toLowerCase().replace(/\s+/g, "_");
      const matched = Object.keys(workflows).find((k) => k === rawKey || k.includes(rawKey));
      if (matched) {
        const out = await TOOLS.run_workflow.execute({ name: matched }, env, channel);
        return typeof out === "object"
          ? { route: "fast_path", ...out }
          : { route: "fast_path", reply: String(out), action: "none" };
      }
    }
  }

  // Zero-LLM Live Weather fast-path
  const wxMatch = low.match(/^(?:mausam|weather)(?:\s+(?:batao|in|ka|ki|of))?\s*([a-zA-Z\s]{2,25})?$/i);
  if (wxMatch) {
    const rawCity = String(wxMatch[1] || "").replace(/\b(batao|kaisa|hai|aaj|ka|ki|in|of)\b/gi, "").trim();
    return { route: "fast_path", reply: await TOOLS.live_weather.execute({ city: rawCity || "Mumbai" }, env, channel), action: "none" };
  }

  // Zero-LLM IST Time / Date
  if (/^(time kya hai|kya time hua|abhi time|current time|time batao|samay kya)$/i.test(low)) {
    return { route: "fast_path", reply: `Abhi IST time hai: ${formatIstReadable(Date.now())}.`, action: "none" };
  }
  if (/^(aaj date|aaj ki date|aaj kya date hai|today date|aaj ka din|date batao)$/i.test(low)) {
    return { route: "fast_path", reply: `Aaj ki IST date: ${getIstNowString().slice(0, 10)}.`, action: "none" };
  }

  // Zero-LLM Safe Arithmetic (strict regex parser — NO eval)
  const mathMatch = low.match(/^(?:calc|calculate|kitna hua)?\s*(\d+(?:\.\d+)?)\s*([+\-*x×/])\s*(\d+(?:\.\d+)?)\s*(?:kitna|kya)?$/i);
  if (mathMatch) {
    const a = Number(mathMatch[1]);
    const op = mathMatch[2].toLowerCase();
    const b = Number(mathMatch[3]);
    let res = NaN;
    if (op === "+") res = a + b;
    else if (op === "-") res = a - b;
    else if (op === "*" || op === "x" || op === "×") res = a * b;
    else if (op === "/" && b !== 0) res = a / b;
    if (Number.isFinite(res)) {
      const out = Math.round(res * 1000) / 1000;
      return { route: "fast_path", reply: `Jawab: ${out.toLocaleString("en-IN")}.`, action: "none" };
    }
  }

  // Zero-LLM Lax direct nav shortcuts
  if (channel === "lax") {
    if (/^(home|home screen|home jao)$/i.test(low)) return { route: "fast_path", reply: "Home screen par ja raha hoon.", action: "home" };
    if (/^(back|back jao|go back|piche jao)$/i.test(low)) return { route: "fast_path", reply: "Peeche ja raha hoon.", action: "back" };
    if (/^(recents|recent apps|app switcher)$/i.test(low)) return { route: "fast_path", reply: "Recent apps khol raha hoon.", action: "recents" };
    if (/^(scroll down|neeche scroll|niche scroll)$/i.test(low)) return { route: "fast_path", reply: "Neeche scroll kar diya.", action: "scroll_down" };
    if (/^(scroll up|upar scroll)$/i.test(low)) return { route: "fast_path", reply: "Upar scroll kar diya.", action: "scroll_up" };
  }

  if (/^(list reminders|reminders dikhao|mere reminders|all reminders|pending reminders)$/i.test(low)) {
    return { route: "fast_path", reply: await TOOLS.list_reminders.execute({}, env, channel), action: "none" };
  }

  if (/^(mere notes|notes dikhao|all notes|list notes)$/i.test(low)) {
    return { route: "fast_path", reply: await TOOLS.get_notes.execute({}, env, channel), action: "none" };
  }

  if (/^(mere goals|goal list|goals dikhao|checklist dikhao)$/i.test(low)) {
    return { route: "fast_path", reply: await TOOLS.goal_planner.execute({ action: "list" }, env, channel), action: "none" };
  }

  if (/^(mere routines|routines dikhao|list routines|routine list)$/i.test(low)) {
    return {
      route: "fast_path",
      reply: await TOOLS.recurring_routine.execute({ action: "list" }, env, channel),
      action: "none",
    };
  }

  if (/^(watch list|watched pages|watchers dikhao|list watchers)$/i.test(low)) {
    return {
      route: "fast_path",
      reply: await TOOLS.page_watcher.execute({ action: "list" }, env, channel),
      action: "none",
    };
  }

  return null;
}

// -------------------- TELEGRAM HANDLERS --------------------
async function handleCallbackQuery(env, cq) {
  try {
    if (cq.data === "speak" && cq.message?.text) {
      await answerCallback(env, cq.id, "Poori awaaz bana raha hoon...");
      await sendVoiceReply(env, cq.message.chat.id, cq.message.text);
    } else {
      await answerCallback(env, cq.id);
    }
  } catch {
    // ignore callback errors
  }
}

async function handleTelegramUpdate(env, ctx, message) {
  const chatId = message.chat.id;
  try {
    if (env.MITRA_KV) {
      ctx.waitUntil(env.MITRA_KV.put("owner_chat_id", String(chatId)));
    }

    const hasPhoto = Boolean(message.photo?.length);
    const hasVoice = Boolean(message.voice?.file_id);
    const hasDoc = Boolean(message.document?.file_id);
    let userText = (message.text || message.caption || "").trim();

    if (hasVoice) {
      await sendAction(env, chatId, "typing");
      userText = await transcribeVoice(env, message.voice.file_id);
      if (!userText) {
        await sendTelegram(env, chatId, "Awaaz clear nahi sunayi di, ek baar dobara bol do.");
        return;
      }
    }

    const lowerText = userText.toLowerCase();

    if (userText === "/start") {
      await sendTelegram(
        env,
        chatId,
        "Mitra 5-in-1 ready hai! Normal text ya voice message bhejein, reminders/routines/goals set karein, photo/PDF bhejein, ya /memory, /skills aur /debug check karein.",
        true
      );
      return;
    }

    if (lowerText === "/skills") {
      const toolList = Object.entries(TOOLS)
        .map(([name, t]) => `• **${name}** — ${t.description}`)
        .join("\n");
      const promptSkills = await getPromptSkills(env);
      const customList = Object.entries(promptSkills)
        .map(([n, s]) => `• **${n}** — ${s.trigger}`)
        .join("\n");
      await sendTelegram(
        env,
        chatId,
        `🧠 **Built-in Tools (${Object.keys(TOOLS).length}):**\n${toolList}\n\n✨ **Prompt Skills (${Object.keys(promptSkills).length}):**\n${customList}`,
        true
      );
      return;
    }

    if (lowerText === "/memory") {
      const facts = await kvGetJson(env, "facts", []);
      const projects = await kvGetJson(env, `proj_${chatId}`, {});
      const projEntries = Object.entries(projects);
      const parts = [];
      if (facts.length) {
        parts.push(`🧠 **Saved Memory Facts:**\n${facts.map((f) => `• ${factText(f)}`).join("\n")}`);
      }
      if (projEntries.length) {
        parts.push(
          `📌 **Permanent Projects:**\n${projEntries.map(([k, v]) => `• **${k}:** ${v}`).join("\n")}`
        );
      }
      await sendTelegram(
        env,
        chatId,
        parts.length ? parts.join("\n\n") : "Abhi memory khali hai.",
        true
      );
      return;
    }

    if (lowerText === "/clear" || /(memory|purani baat|chat).*(clear|saaf|bhool|reset|delete)/i.test(userText)) {
      if (env.MITRA_KV) {
        await Promise.all([
          env.MITRA_KV.delete("hist_telegram"),
          env.MITRA_KV.delete(`mem_${chatId}`),
        ]);
      }
      await sendTelegram(
        env,
        chatId,
        "Chat history saaf kar di! (Saved Facts, Reminders, Routines, Goals, Watchers aur Notes safe hain.)"
      );
      return;
    }

    if (lowerText === "/crashes" || lowerText === "/crash") {
      const latest = await kvGetJson(env, "last_crash_report", null);
      const history = await kvGetJson(env, "crash_history", []);
      if (!latest) {
        await sendTelegram(env, chatId, "Abhi tak koi crash report nahi aayi hai.");
        return;
      }
      const msg =
        `🚨 Latest Lax AI Crash (${Array.isArray(history) ? history.length : 1} saved)\n` +
        `ID: ${latest.id}\n` +
        `Version: ${latest.app_version} (Build ${latest.version_code})\n` +
        `Device: ${latest.device} | Android ${latest.android_release} (SDK ${latest.android_sdk})\n` +
        `Source: ${latest.source} | Thread: ${latest.thread}\n` +
        `Time (IST): ${latest.time_ist}\n\n` +
        `Error: ${latest.summary}\n\n` +
        `Stack:\n${String(latest.stack_trace || "").slice(0, 1500)}`;
      await sendTelegram(env, chatId, msg, false);
      return;
    }

    if (lowerText === "/clearcrashes") {
      if (env.MITRA_KV) {
        await Promise.all([
          env.MITRA_KV.delete("last_crash_report"),
          env.MITRA_KV.delete("crash_history"),
        ]);
      }
      await sendTelegram(env, chatId, "Crash reports clear kar diye hain.");
      return;
    }

    if (lowerText === "/debug") {
      const r =
        `🔍 **Mitra 5-in-1 Status (Fast Edition):**\n\n` +
        `• **Fast Router (Groq):** ${env.GROQ_API_KEY ? `✅ ${env.GROQ_MODEL || DEFAULT_GROQ_MODEL}` : "❌ Missing"}\n` +
        `• **Deep / Vision / Live (Gemini):** ${env.GEMINI_API_KEY ? `✅ ${env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL}` : "❌ Missing"}\n` +
        `• **FreeLLM Fallback:** ${env.OPUS_BASE_URL && env.OPUS_API_KEY ? "✅ Configured" : "⚪ Not set"}\n` +
        `• **KV Memory:** ${env.MITRA_KV ? "✅ Connected" : "❌ Missing"}\n` +
        `• **Tools:** ${Object.keys(TOOLS).length} active\n` +
        `• **Knowledge URL:** ${env.KNOWLEDGE_URL ? "✅ Set" : "⚪ Not set"}\n` +
        `• **Voice STT / TTS:** ${env.GROQ_API_KEY ? "✅ Whisper" : "❌"} / ${env.GEMINI_API_KEY ? "✅ Puck" : "⚠️ Fallback"}`;
      await sendTelegram(env, chatId, r);
      return;
    }

    if (userText.startsWith("/delskill ") || (/skill/i.test(userText) && /(hata|delete|remove|nikal)/i.test(userText))) {
      const saved = await kvGetJson(env, "skills", {});
      const found = Object.keys(saved).find((n) => lowerText.includes(n.toLowerCase()));
      if (found) {
        delete saved[found];
        await kvPutJson(env, "skills", saved);
        await sendTelegram(env, chatId, `🗑️ **${found}** skill hata di hai.`);
      } else {
        await sendTelegram(env, chatId, "Yeh custom skill nahi mili.");
      }
      return;
    }

    if (
      /(pehli|dusri|teesri|woh|wo|yeh|ye|abhi wali|upar wali|first|second).*(repo|skill|link).*(install|daal|dal|add|laga)/i.test(userText) &&
      !userText.includes("http")
    ) {
      const lastRepos = await kvGetJson(env, `repos_${chatId}`, []);
      if (lastRepos.length > 0) {
        let idx = 0;
        if (/(dusri|doosri|second|2nd)/i.test(userText) && lastRepos[1]) idx = 1;
        else if (/(teesri|third|3rd)/i.test(userText) && lastRepos[2]) idx = 2;
        await installGithubUrl(env, chatId, lastRepos[idx]);
        return;
      }
    }

    const githubMatch = userText.match(/https?:\/\/(?:www\.)?(?:github\.com|raw\.githubusercontent\.com)\/\S+/i);
    if (githubMatch && /(install|add|daal|dal|laga|save|jod|skill)/i.test(userText)) {
      await installGithubUrl(env, chatId, githubMatch[0]);
      return;
    }

    if (
      !hasPhoto &&
      !hasDoc &&
      !userText.startsWith("/") &&
      !userText.includes("http") &&
      /skill/i.test(userText) &&
      /(bana|create|taiyar|likh|add|save|jod|nayi)/i.test(userText)
    ) {
      await sendAction(env, chatId, "typing");
      await sendTelegram(env, chatId, "Nayi skill design kar raha hoon...");
      const creatorSys = `Tum AI Skill Architect ho. Sirf valid JSON return karo: {"name":"short_name","trigger":"kab chalegi","prompt":"detailed instructions"}`;
      const raw = await callSmartLlm(env, "groq", creatorSys, userText, true);
      const parsed = extractJson(raw);
      if (parsed?.name && parsed?.prompt) {
        const cleanName = String(parsed.name).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 25);
        const saved = await kvGetJson(env, "skills", {});
        saved[cleanName] = { trigger: parsed.trigger || userText, prompt: String(parsed.prompt).slice(0, 3000) };
        await kvPutJson(env, "skills", saved);
        await sendTelegram(env, chatId, `✅ **${cleanName}** skill save ho gayi!\n📌 **Kab chalegi:** ${saved[cleanName].trigger}`, true);
        return;
      }
    }

    if (
      !hasPhoto &&
      !hasDoc &&
      /(project).*(save|update|add|likh|status|done|baki)/i.test(userText) &&
      !/(kitna|kahan|dikhao|batao|list)/i.test(userText)
    ) {
      const extSys = `Extract project name and short status update from user text. Return STRICT JSON: {"name":"ProjectName","status":"Short Hinglish status"}`;
      const raw = await callSmartLlm(env, "groq", extSys, userText, true);
      const parsed = extractJson(raw);
      if (parsed?.name && parsed?.status) {
        const projects = await kvGetJson(env, `proj_${chatId}`, {});
        projects[parsed.name] = parsed.status;
        await kvPutJson(env, `proj_${chatId}`, projects);
        await sendTelegram(env, chatId, `📌 **Project save ho gaya!**\n• **${parsed.name}:** ${parsed.status}`, true);
        return;
      }
    }

    if (
      env.AI &&
      !hasPhoto &&
      !hasDoc &&
      !userText.startsWith("/") &&
      (/(photo|image|diagram|poster|logo|sketch).*(banao|bana|dikhao|bhejo|create|generate)/i.test(userText) ||
        /(banao|bana|dikhao|create|generate).*(photo|image|diagram|poster|logo|sketch)/i.test(userText))
    ) {
      await generateAndSendImage(env, chatId, userText);
      return;
    }

    await sendAction(env, chatId, "typing");

    if (hasPhoto || hasDoc) {
      const fileId = hasPhoto ? message.photo[message.photo.length - 1].file_id : message.document.file_id;
      const mimeType = hasPhoto ? "image/jpeg" : message.document.mime_type || "application/pdf";
      const fileRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
      const filePath = (await fileRes.json())?.result?.file_path;
      if (filePath) {
        const buf = await (await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`)).arrayBuffer();
        const promptText =
          userText ||
          (hasDoc
            ? "Is document/PDF ko padh kar main points aur summary Hinglish mein batao."
            : "Is photo mein kya hai? Clear Hinglish mein samjhao.");
        const visionSys =
          "Tum Mitra ho—ek helpful Indian AI dost. Hinglish mein clear, crisp points mein jawab do. Markdown tables ya ### headings mat use karo.";
        const reply = await callGemini(env, visionSys, promptText, false, false, {
          mime_type: mimeType,
          data: arrayBufferToBase64(buf),
        });
        await sendTelegram(env, chatId, reply || "File analyze nahi ho payi.", true);
        return;
      }
    }

    const result = await processCommand(env, ctx, userText, "telegram");
    const replyText = String(result.reply || "Done.");

    const foundRepos = replyText.match(
      /https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^\s)\]]+)?/gi
    );
    if (foundRepos?.length) {
      ctx.waitUntil(kvPutJson(env, `repos_${chatId}`, [...new Set(foundRepos)].slice(0, 5)));
    }

    const heardPrefix = hasVoice ? `🎙️ "${userText}"\n\n` : "";
    await sendTelegram(env, chatId, `${heardPrefix}${replyText}`, true);
  } catch (err) {
    await sendTelegram(env, chatId, `Error aa gaya: ${String(err?.message || err)}`);
  }
}

// -------------------- CORE ROUTER + HYBRID MEMORY --------------------
async function processCommand(env, ctx, userText, channel) {
  // 1) Zero-LLM Instant Fast-Path
  const fastHit = await tryInstantFastPath(env, userText, channel);
  if (fastHit) {
    return {
      route: fastHit.route,
      reply: fastHit.reply,
      action: fastHit.action || "none",
      package_name: "",
      target_text: "",
      target_id: "",
      x: 0,
      y: 0,
      text: "",
      url: fastHit.url || "",
      continue_loop: false,
    };
  }

  const facts = await kvGetJson(env, "facts", []);
  const histKey = `hist_${channel}`;
  const history = await kvGetJson(env, histKey, []);
  const promptSkills = await getPromptSkills(env);

  // Hybrid BM25 + recency ranked memory (replaces blind slice(-15))
  const rankedFacts = rankMemories(
    facts.map((f) => ({ text: factText(f), ts: factTs(f) })),
    userText,
    10
  );
  const memoryBlock = rankedFacts.length ? rankedFacts.map((m) => m.text).join(" | ") : "none";

  // Compact headers ONLY in router prompt — STATIC prefix FIRST for Groq automatic prefix caching
  const toolDocs = Object.entries(TOOLS)
    .map(([name, t]) => `- ${name}: ${t.description} ${JSON.stringify(t.parameters)}`)
    .join("\n");
  const compactSkillHeaders = Object.entries(promptSkills)
    .map(([n, s]) => `- [${n}]: ${String(s.trigger || "").slice(0, 100)}`)
    .join("\n");

  const needsLiveSearch =
    /(price|rate|sasta|amazon|flipkart|deal|offer|review|news|aaj|today|latest|live|weather|kitne ka|kahan dekhein|ott|stream|trailer)/i.test(
      userText
    );

  const routerSystem = `Tum "Mitra" (aur phone par "Lax AI") ho. Natural, warm Indian Hindi/Hinglish mein short reply do (no markdown tables, TTS-friendly, ZERO American phrasing). Channel lax par reply hamesha ultra-short rakho (1-2 chhote sentences, max 25 words) taaki voice turant bole.

Tools (route="tool_call"):
${toolDocs}

Prompt Skills (route="chat_deep" jab match ho):
${compactSkillHeaders}

Phone Actions (route="device_action", sirf phone/lax par):
- open_app (package_name optional, target_text = app name)
- open_url (url)
- open_url_and_act (url = legit https URL, target_text = goal to do after opening page)
- open_app_and_act (package_name optional, target_text = app name, text = goal after opening app)
- read_screen (target_text = goal on current screen)
- back / home / recents / open_notifications / scroll_down / scroll_up / swipe_left / swipe_right / take_screenshot

Safety Rules:
- Piracy/illegal movie download sites ya CAPTCHA bypass kabhi mat open/assist karo. Movie/show ke liye official apps (YouTube, JioHotstar, Netflix, Prime Video, MX Player) ya Google Search use karo.
- Payments/UPI, delete, login, ya final send se pehle hamesha ruk kar user confirmation lo.

STRICT JSON only:
{"route":"chat_fast|chat_deep|tool_call|device_action","reply":"short Hindi/Hinglish reply","tool_name":"","params":{},"action":"none","package_name":"","target_text":"","text":"","url":""}
Routing:
- Quick chat -> chat_fast
- Coding, detailed plan, live price/review/reel/ideas/OTT -> chat_deep
- Reminder/routine/note/goal/watcher/web_reader/github/knowledge/photopea/apk/gst_margin_calc/recall_all/draft_whatsapp_link/live_weather/live_news_india/currency_converter/youtube_video_summary/smart_translate_polish/save_workflow/list_workflows/delete_workflow/run_workflow/deep_research/send_to_telegram -> tool_call
- Open app/website/scroll/notifications/screen automation -> device_action`;

  const recentText = history
    .slice(-MAX_HISTORY)
    .map((m) => `${m.role}: ${m.text}`)
    .join("\n");
  // Dynamic context placed in user tail so system prompt prefix stays cacheable
  const routerPrompt = `IST: ${getIstNowString()} | Channel: ${channel}\nMemory: ${memoryBlock}\n${recentText ? "Recent:\n" + recentText + "\n\n" : ""}User: ${userText}`;

  const raw = await callSmartLlm(env, "groq", routerSystem, routerPrompt, true);
  const parsed = extractJson(raw) || { route: "chat_fast", reply: raw };

  let output = {
    route: parsed.route || "chat_fast",
    reply: parsed.reply || "Thik hai, samajh gaya.",
    action: "none",
    package_name: parsed.package_name || "",
    target_text: parsed.target_text || "",
    target_id: "",
    x: 0,
    y: 0,
    text: parsed.text || "",
    url: parsed.url || "",
    continue_loop: false,
  };

  if (parsed.route === "chat_deep" || (parsed.route === "chat_fast" && needsLiveSearch)) {
    const matchedSkills = selectTopSkills(promptSkills, userText, 2);
    const fullSkillInstructions = matchedSkills
      .map(([n, s]) => `- [${n}] (${s.trigger}): ${String(s.prompt).slice(0, 400)}`)
      .join("\n");
    const deepSys = `Tum Mitra/Lax ho. Warm, clear, accurate Indian Hindi/Hinglish mein concise points mein jawab do. No markdown tables or ### headings.${fullSkillInstructions ? "\nActive Prompt Skills:\n" + fullSkillInstructions : ""}`;
    output.route = "chat_deep";
    output.reply = await callSmartLlm(env, "gemini", deepSys, routerPrompt, false, needsLiveSearch);
  } else if (parsed.route === "tool_call" && parsed.tool_name && TOOLS[parsed.tool_name]) {
    const toolOut = await TOOLS[parsed.tool_name].execute(parsed.params || {}, env, channel);
    if (typeof toolOut === "object" && toolOut !== null) {
      output.reply = toolOut.reply || "Done.";
      output.action = toolOut.action || "none";
      output.url = toolOut.url || "";
      output.package_name = toolOut.package_name || output.package_name;
      output.target_text = toolOut.target_text || output.target_text;
      output.text = toolOut.text || output.text;
      output.continue_loop = Boolean(toolOut.continue_loop);
    } else {
      output.reply = String(toolOut);
    }
  } else if (parsed.route === "device_action") {
    output.action = parsed.action || "none";
    if (output.action === "open_photopea") {
      output.action = "open_url";
      output.url = "https://www.photopea.com/";
    } else if (output.action === "open_url" || output.action === "open_url_and_act") {
      if (!isSafePublicUrl(output.url)) {
        output.reply = "Safety ke liye sirf valid public http/https website open ki ja sakti hai.";
        output.action = "none";
        output.url = "";
        output.continue_loop = false;
      } else if (channel === "telegram") {
        output.reply = `${output.reply}\nLink: ${output.url}\n(Auto-navigation ke liye Lax AI par bolein.)`;
        output.action = "none";
        output.continue_loop = false;
      } else if (output.action === "open_url_and_act") {
        output.target_text = parsed.target_text || userText;
        output.continue_loop = true;
      }
    } else if (
      channel === "telegram" &&
      output.action !== "none"
    ) {
      output.reply = "Yeh phone action hai — isse apne Lax AI app par bolein.";
      output.action = "none";
    } else if (output.action === "read_screen") {
      output.target_text = parsed.target_text || userText;
      output.continue_loop = true;
    } else if (output.action === "open_app_and_act") {
      output.text = parsed.text || userText;
      output.continue_loop = true;
    }
  }

  const nextHist = [
    ...history,
    { role: "user", text: userText.slice(0, 600) },
    { role: "assistant", text: String(output.reply).slice(0, 400) },
  ].slice(-MAX_HISTORY);
  ctx.waitUntil(kvPutJson(env, histKey, nextHist));

  // Gate background fact extraction: skip greetings, short cmds, and sensitive financial/auth text
  const isSensitive = /\b(otp|pin|password|cvv|bank|upi|account|card number|ifsc|aadhaar|pan)\b/i.test(userText);
  const looksMemorable = /(mera|meri|mere|main|hum|shop|store|project|yaad|prefer|hamesha|kabhi|naam|number|timing|rule|pasand|rehta|kaam|business|margin|supplier|favourite|favorite)/i.test(userText);
  if (userText.length >= 16 && !isSensitive && looksMemorable && !/^(hi|hello|haan|ok|okay|thanks|shukriya|bye)/i.test(userText)) {
    ctx.waitUntil(extractAndSaveFacts(env, userText, output.reply, facts));
  }

  return output;
}

// -------------------- 4-PHASE HYBRID VISION + ACCESSIBILITY MOBILE-AGENT --------------------
async function planUiStep(env, goal, uiTree, stepNum, meta = {}) {
  const nodes = Array.isArray(uiTree) ? uiTree.slice(0, 60) : [];
  // Deterministic sensitive-screen safety stop before calling LLM
  const joinedText = nodes.map((n) => `${n.text || ""} ${n.desc || ""} ${n.t || ""}`).join(" ").toLowerCase();
  if (/(enter upi pin|upi pin|enter otp|verify you are human|recaptcha|hcaptcha|security check|enter cvv|enter password|confirm payment)/i.test(joinedText)) {
    return {
      reply: "Sensitive screen (PIN/OTP/CAPTCHA/Payment) dikh rahi hai — aap khud complete karein.",
      action: "done",
      target_id: "",
      target_text: "",
      x: 0,
      y: 0,
      coord_mode: "px",
      text: "",
      url: "",
      package_name: "",
      subgoal: "",
      note: "",
      speak: true,
      continue_loop: false,
    };
  }

  const hasImage = Boolean(meta.screenImageB64 && meta.screenImageB64.length > 100 && env.GEMINI_API_KEY);
  const useVision = hasImage && (nodes.length < 5 || meta.screenChanged === false || meta.lastActionOk === false || Boolean(meta.stuckWarning));
  const compactTree = JSON.stringify(nodes);
  const coordRule = useVision
    ? `- Screenshot attached hai. Tap/long_press ke liye normalized 0..1000 coordinates (x, y) do aur coord_mode="norm1000" rakho.`
    : `- Node ke cx, cy ko x, y mein daalo aur coord_mode="px" rakho jab action="tap" ya "long_press" ho.`;

  const sys = `Tum Lax 4-Phase Autonomous Mobile-Agent ho (Manager -> Executor -> Reflector -> Notetaker).
Available actions: tap | input | input_and_enter | long_press | scroll_down | scroll_up | swipe_left | swipe_right | open_app | open_url | back | home | open_notifications | take_screenshot | wait | done
Return STRICT JSON only:
{"reply":"short Hindi/Hinglish status (max 12 words; jab action=done ho toh poora final answer do)","subgoal":"current sub-goal","note":"optional 1-line fact/price/result seen on screen to remember across steps","action":"tap|input|input_and_enter|long_press|scroll_down|scroll_up|swipe_left|swipe_right|open_app|open_url|back|home|open_notifications|take_screenshot|wait|done","target_id":"","target_text":"","package_name":"","url":"","x":0,"y":0,"coord_mode":"${useVision ? "norm1000" : "px"}","text":"","continue_loop":true}
Rules:
- Search box mein type karke submit karna ho toh "input_and_enter" use karo.
- Agar screen par koi important price, rating, title ya result dikhe jo goal ke liye useful hai, usse "note" field mein likho.
- Page/app load ho raha ho toh "wait" use karo.
- Goal achieve ho jaye, login/CAPTCHA aaye, piracy/illegal download gate ho, ya confirmation zaroori ho (UPI/payment, delete, password, final send) toh action="done", continue_loop=false rakho aur reply mein accumulated notes + final answer saaf Hindi/Hinglish mein batado.
- Agar screen_changed=false ya last_action_ok=false ya stuck_warning ho toh same button dobara mat dabao — scroll, back, ya dusra element try karo.
${coordRule}`;

  const histBlock = Array.isArray(meta.history) && meta.history.length
    ? `\nRecent steps:\n${meta.history.join("\n")}`
    : "";
  const notesBlock = Array.isArray(meta.agentNotes) && meta.agentNotes.length
    ? `\nCollected Notes:\n${meta.agentNotes.join("\n")}`
    : "";
  const warnBlock = meta.stuckWarning ? `\nWARNING: ${meta.stuckWarning}` : "";
  const pkgBlock = meta.pkg ? `\nApp: ${meta.pkg}` : "";
  const dimBlock = meta.screenW > 0 && meta.screenH > 0 ? ` (${meta.screenW}x${meta.screenH})` : "";
  const subBlock = meta.subgoal ? `\nPrevious subgoal: ${meta.subgoal}` : "";
  const reflectBlock = `\nscreen_changed: ${meta.screenChanged === false ? "false" : "true"} | last_action_ok: ${meta.lastActionOk === false ? "false" : "true"}`;
  const prompt = `Goal: ${goal}\nStep: ${stepNum}/15${pkgBlock}${dimBlock}${subBlock}${reflectBlock}${notesBlock}${histBlock}${warnBlock}\nNodes (${nodes.length}): ${compactTree}`;

  let raw = "";
  if (useVision) {
    try {
      raw = await callGemini(env, sys, prompt, true, false, {
        mime_type: "image/jpeg",
        data: meta.screenImageB64,
      });
    } catch {
      raw = await callSmartLlm(env, "groq", sys, prompt, true);
    }
  } else {
    raw = await callSmartLlm(env, "groq", sys, prompt, true);
  }

  const parsed = extractJson(raw);
  if (!parsed) {
    return {
      reply: "Screen samajh nahi aayi, manual check kar lein.",
      action: "done",
      target_id: "",
      target_text: "",
      package_name: "",
      url: "",
      x: 0,
      y: 0,
      coord_mode: "px",
      text: "",
      subgoal: "",
      note: "",
      speak: true,
      continue_loop: false,
    };
  }
  const safeUrl = parsed.action === "open_url" && parsed.url && isSafePublicUrl(parsed.url) ? String(parsed.url) : "";
  const action = parsed.action || "done";
  const isDone = action === "done" || action === "none" || !parsed.continue_loop;
  return {
    reply: parsed.reply || "Step kar raha hoon.",
    action,
    target_id: parsed.target_id || "",
    target_text: parsed.target_text || "",
    package_name: parsed.package_name || "",
    url: safeUrl,
    x: Number(parsed.x || 0),
    y: Number(parsed.y || 0),
    coord_mode: parsed.coord_mode === "norm1000" ? "norm1000" : (useVision ? "norm1000" : "px"),
    text: parsed.text || "",
    subgoal: String(parsed.subgoal || "").slice(0, 80),
    note: String(parsed.note || "").slice(0, 140),
    speak: isDone,
    continue_loop: Boolean(parsed.continue_loop && action !== "done"),
  };
}

// -------------------- AUTO FACT EXTRACTION (MEM0 PATTERN) --------------------
async function extractAndSaveFacts(env, userText, replyText, existingFacts) {
  try {
    if (!env.MITRA_KV) return;
    const existingList = existingFacts.map((f) => factText(f));
    const sys = `Conversation se sirf permanent, useful user facts nikalo (preferences, ongoing projects, shop details, rules, important names). OTP/PIN/password/bank/UPI kabhi save mat karo. Return STRICT JSON: {"facts":["short fact 1"]}`;
    const prompt = `Existing: ${JSON.stringify(existingList.slice(-20))}\nUser: ${userText}\nAssistant: ${replyText}`;
    const raw = await callSmartLlm(env, "groq", sys, prompt, true);
    const parsed = extractJson(raw);
    const found = Array.isArray(parsed?.facts) ? parsed.facts : [];
    if (!found.length) return;

    const existingLower = new Set(existingList.map((f) => f.toLowerCase()));
    const merged = [...existingFacts];
    const now = Date.now();
    for (const f of found) {
      const clean = String(f).trim();
      if (
        clean.length > 5 &&
        !/\b(otp|pin|password|cvv|bank|upi|account)\b/i.test(clean) &&
        !existingLower.has(clean.toLowerCase())
      ) {
        merged.push({ text: clean, ts: now });
        existingLower.add(clean.toLowerCase());
      }
    }
    if (merged.length !== existingFacts.length) {
      await kvPutJson(env, "facts", merged.slice(-MAX_FACTS));
    }
  } catch {
    // Silent background failure
  }
}

// -------------------- GITHUB WEBHOOK (N8N PATTERN) --------------------
async function handleGithubWebhook(request, env) {
  const rawBody = await request.text();
  const simpleToken = request.headers.get("X-Mitra-Token") || "";
  const ghSig = request.headers.get("X-Hub-Signature-256") || "";

  let authorized = false;
  if (env.LAX_API_KEY && simpleToken && (await timingSafeEqualHash(simpleToken, env.LAX_API_KEY))) {
    authorized = true;
  } else if (env.GITHUB_WEBHOOK_SECRET && ghSig) {
    authorized = await verifyGithubSignature(env.GITHUB_WEBHOOK_SECRET, rawBody, ghSig);
  }
  if (!authorized) {
    return jsonRes({ ok: false, error: "Unauthorized webhook" }, 401);
  }

  let payload = {};
  try {
    payload = JSON.parse(rawBody || "{}");
  } catch {
    return jsonRes({ ok: false, error: "Invalid JSON" }, 400);
  }
  let info = null;
  let alertText = "";

  if (payload.workflow_run) {
    if (payload.action !== "completed") {
      return jsonRes({ ok: true, ignored: true });
    }
    const run = payload.workflow_run;
    info = {
      repo: payload.repository?.full_name || "GitHub repo",
      status: run.conclusion || "completed",
      branch: run.head_branch || "",
      url: run.html_url || "",
      time: Date.now(),
    };
    const icon = info.status === "success" ? "✅ READY" : "❌ FAILED";
    alertText = `APK Build ${icon}!\nRepo: ${info.repo}\nWorkflow: ${run.name}\nBranch: ${info.branch}\nLink: ${info.url}`;
  } else {
    info = {
      repo: payload.repo || "lax-ai",
      status: payload.status || "success",
      url: payload.url || payload.run_url || "",
      time: Date.now(),
    };
    const icon = info.status === "success" ? "✅" : "⚠️";
    alertText =
      payload.message ||
      `${icon} **Build Alert (${info.repo}):** ${String(info.status).toUpperCase()}\nLink: ${info.url}`;
  }

  await kvPutJson(env, "latest_apk", info);
  const targetChatId = env.ALLOWED_TELEGRAM_ID || (env.MITRA_KV ? await env.MITRA_KV.get("owner_chat_id") : "");
  if (targetChatId) {
    await sendTelegram(env, targetChatId, alertText, false);
  }
  return jsonRes({ ok: true, notified: Boolean(targetChatId) });
}

// -------------------- CRON: REMINDERS, ROUTINES, WATCHERS, BRIEFING --------------------
async function runScheduled(env) {
  if (!env.MITRA_KV) return 0;
  const targetChatId = env.ALLOWED_TELEGRAM_ID || (await env.MITRA_KV.get("owner_chat_id"));
  if (!targetChatId) return 0;

  const now = Date.now();
  const istDate = new Date(now + IST_OFFSET_MS);
  const istDayStr = istDate.toISOString().slice(0, 10);
  const istHour = istDate.getUTCHours();
  const istMin = istDate.getUTCMinutes();
  const istNowMinutes = istHour * 60 + istMin;
  const istDayName = DAY_NAMES[istDate.getUTCDay()];

  // 1) One-time reminders (persist remaining immediately per sent item to prevent duplicate re-fires on crash)
  const list = await kvGetJson(env, "reminders", []);
  const due = list.filter((r) => r.dueMs <= now);
  let remaining = list.filter((r) => r.dueMs > now);

  let sent = 0;
  for (let i = 0; i < due.length; i++) {
    const r = due[i];
    const ok = await sendTelegram(env, targetChatId, `⏰ **Reminder:** ${r.text}`, true);
    if (ok) {
      sent++;
      const unsentDue = due.slice(i + 1);
      await kvPutJson(env, "reminders", [...remaining, ...unsentDue]);
    }
  }

  // 2) Recurring routines (5-min window + daily dedupe)
  const routines = await kvGetJson(env, "routines", []);
  for (const rt of routines) {
    const m = String(rt.time_ist || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const rtDays = String(rt.days || "daily").toLowerCase();
    const dayMatches = rtDays === "daily" || rtDays.includes(istDayName);
    if (!dayMatches) continue;
    const rtMinutes = Number(m[1]) * 60 + Number(m[2]);
    if (istNowMinutes >= rtMinutes && istNowMinutes < rtMinutes + 5) {
      const dedupeKey = `rt_${rt.id}_${istDayStr}`;
      const fired = await env.MITRA_KV.get(dedupeKey);
      if (!fired) {
        await sendTelegram(env, targetChatId, `🔁 **Routine (${rt.time_ist} IST):** ${rt.text}`, true);
        await env.MITRA_KV.put(dedupeKey, "1", { expirationTtl: 86400 });
        sent++;
      }
    }
  }

  // 3) Page watchers (check at most 2 per tick, once every 30 min each)
  const watchers = await kvGetJson(env, "watchers", []);
  if (watchers.length > 0) {
    let checked = 0;
    let dirty = false;
    for (const w of watchers) {
      if (checked >= 2) break;
      if (now - (w.lastCheckedMs || 0) < 30 * 60 * 1000) continue;
      checked++;
      dirty = true;
      w.lastCheckedMs = now;
      try {
        const newHash = await fetchPageHash(w.url);
        if (newHash && w.lastHash && newHash !== w.lastHash) {
          w.lastHash = newHash;
          await sendTelegram(
            env,
            targetChatId,
            `🔔 **Page Change Alert (${w.label}):**\nUpdate detect hua hai!\nLink: ${w.url}`,
            true
          );
          sent++;
        } else if (newHash && !w.lastHash) {
          w.lastHash = newHash;
        }
      } catch {
        // retry next window
      }
    }
    if (dirty) await kvPutJson(env, "watchers", watchers);
  }

  // 4) Optional Daily Briefing (DAILY_BRIEF_HOUR_IST e.g. "9")
  if (env.DAILY_BRIEF_HOUR_IST !== undefined && env.DAILY_BRIEF_HOUR_IST !== "") {
    const dayKey = `brief_${istDayStr}`;
    const alreadySent = await env.MITRA_KV.get(dayKey);
    if (istHour === Number(env.DAILY_BRIEF_HOUR_IST) && !alreadySent) {
      const pendingText = remaining.length
        ? remaining.map((r) => `• ${r.text} (${formatIstReadable(r.dueMs)})`).join("\n")
        : "Aaj koi pending reminder nahi hai.";
      const projects = await kvGetJson(env, `proj_${targetChatId}`, {});
      const projLines = Object.entries(projects).map(([k, v]) => `• **${k}:** ${v}`).join("\n");
      let brief = `🌅 **Good Morning! Mitra Daily Update:**\n\n⏰ **Reminders:**\n${pendingText}`;
      if (projLines) brief += `\n\n📌 **Active Projects:**\n${projLines}`;
      if (routines.length) {
        brief += `\n\n🔁 **Routines:**\n${routines.map((rt) => `• ${rt.time_ist} — ${rt.text}`).join("\n")}`;
      }
      try {
        const newsText = await TOOLS.live_news_india.execute({}, env, "telegram");
        const top3 = String(newsText).split("\n").slice(1, 4).join("\n");
        if (top3) brief += `\n\n📰 **Top India News:**\n${top3}`;
      } catch {
        // non-blocking
      }
      await sendTelegram(env, targetChatId, brief, true);
      await env.MITRA_KV.put(dayKey, "1", { expirationTtl: 86400 });
    }
  }
  return sent;
}

// -------------------- LLM PROVIDERS + FALLBACK --------------------
async function callSmartLlm(env, prefer, systemPrompt, userPrompt, jsonMode, useSearch = false) {
  const order = prefer === "gemini" ? ["gemini", "groq", "freellm"] : ["groq", "gemini", "freellm"];
  let lastErr = null;
  for (const provider of order) {
    try {
      if (provider === "groq" && env.GROQ_API_KEY) {
        return await callGroq(env, systemPrompt, userPrompt, jsonMode);
      }
      if (provider === "gemini" && env.GEMINI_API_KEY) {
        try {
          return await callGemini(env, systemPrompt, userPrompt, jsonMode, useSearch);
        } catch (gemErr) {
          if (useSearch) {
            return await callGemini(env, systemPrompt, userPrompt, jsonMode, false);
          }
          throw gemErr;
        }
      }
      if (provider === "freellm" && env.OPUS_BASE_URL && env.OPUS_API_KEY) {
        return await callFreeLlm(env, systemPrompt, userPrompt);
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Koi bhi LLM API key configured nahi hai (GROQ_API_KEY / GEMINI_API_KEY).");
}

async function callGroq(env, systemPrompt, userPrompt, jsonMode) {
  const model = env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
  const makeReq = async (withJsonFmt, withEffort) => {
    const body = {
      model,
      temperature: jsonMode ? 0.1 : 0.6,
      max_tokens: jsonMode ? 350 : 700,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    };
    if (withEffort) body.reasoning_effort = "low";
    if (withJsonFmt) body.response_format = { type: "json_object" };
    return fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.GROQ_API_KEY}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(14000),
    });
  };

  let res = await makeReq(jsonMode, true);
  if (!res.ok && res.status === 400) res = await makeReq(jsonMode, false);
  if (!res.ok && jsonMode && res.status === 400) res = await makeReq(false, false);
  if (!res.ok) throw new Error(`Groq HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content?.trim() || "";
  if (!content) throw new Error("Groq returned empty content");
  return content;
}

async function callGemini(env, systemPrompt, userPrompt, jsonMode, useSearch = false, inlineFile = null) {
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const userParts = inlineFile ? [{ text: userPrompt }, { inline_data: inlineFile }] : [{ text: userPrompt }];
  const body = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: "user", parts: userParts }],
    generationConfig: {
      temperature: jsonMode ? 0.1 : 0.6,
      ...(jsonMode && !useSearch ? { responseMimeType: "application/json" } : {}),
    },
  };
  if (useSearch && !jsonMode) body.tools = [{ google_search: {} }];

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  const text = parts.map((p) => p.text || "").join("").trim();
  if (!text) throw new Error("Gemini returned empty content");
  return text;
}

async function callFreeLlm(env, systemPrompt, userPrompt) {
  const base = String(env.OPUS_BASE_URL || "").trim().replace(/\/$/, "");
  if (!base || !env.OPUS_API_KEY) throw new Error("FreeLLM not configured");
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPUS_API_KEY}`,
    },
    body: JSON.stringify({
      model: env.CLAUDE_FAST_MODEL || "auto",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`FreeLLM HTTP ${res.status}`);
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content?.trim() || "";
  if (!content) throw new Error("FreeLLM empty response");
  return content;
}

// -------------------- VOICE STT / TTS & MEDIA --------------------
async function transcribeVoice(env, fileId) {
  if (!env.GROQ_API_KEY || !env.TELEGRAM_BOT_TOKEN) return "";
  try {
    const fileRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
    const filePath = (await fileRes.json())?.result?.file_path;
    if (!filePath) return "";

    const audioBuffer = await (await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`)).arrayBuffer();
    const form = new FormData();
    form.append("file", new Blob([audioBuffer], { type: "audio/ogg" }), "voice.ogg");
    form.append("model", "whisper-large-v3-turbo");
    form.append("prompt", "Natural Hinglish conversation in Hindi and English.");

    const sttRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(15000),
    });
    return ((await sttRes.json())?.text || "").trim();
  } catch {
    return "";
  }
}

async function synthesizeGeminiWav(env, rawText, voiceStyle = "") {
  if (!env.GEMINI_API_KEY) return null;
  const speechText = cleanTextForSpeech(rawText).slice(0, 450);
  if (!speechText || speechText.length < 2) return null;
  const vs = String(voiceStyle || "").toLowerCase();
  const voiceName = vs.includes("kore")
    ? "Kore"
    : vs.includes("charon")
    ? "Charon"
    : env.GEMINI_VOICE || "Puck";

  let textHash = 2166136261;
  for (let i = 0; i < speechText.length; i++) {
    textHash ^= speechText.charCodeAt(i);
    textHash = Math.imul(textHash, 16777619);
  }
  const cacheKey = `https://tts-cache-v3.mitra.internal/${encodeURIComponent(voiceName)}/${(textHash >>> 0).toString(16)}_${speechText.length}`;
  try {
    const cached = await caches.default.match(cacheKey);
    if (cached) {
      const ab = await cached.arrayBuffer();
      if (ab.byteLength > 44) return { bytes: new Uint8Array(ab), cacheStatus: "HIT" };
    }
  } catch {
    // ignore cache read errors
  }

  // Send ONLY pure verbatim speechText — NEVER prepend prose instructions inside contents.parts.text
  // (Gemini TTS reads/hallucinates prose directions). Lock Indian Hindi/Hinglish natively via speechConfig.languageCode.
  const models = [
    { id: "gemini-3.8-flash-lite-tts", newSchema: false, withLang: true },
    { id: "gemini-3.8-flash-lite-tts", newSchema: true, withLang: true },
    { id: "gemini-3.8-flash-tts", newSchema: false, withLang: true },
    { id: "gemini-2.5-flash-preview-tts", newSchema: false, withLang: true },
    { id: "gemini-2.5-flash-preview-tts", newSchema: false, withLang: false },
  ];

  for (const m of models) {
    try {
      const voiceConfig = m.newSchema
        ? { voice: voiceName }
        : { prebuiltVoiceConfig: { voiceName } };
      const speechConfig = m.withLang
        ? { voiceConfig, languageCode: "hi-IN" }
        : { voiceConfig };
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${m.id}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": env.GEMINI_API_KEY,
          },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: speechText }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig,
            },
          }),
          signal: AbortSignal.timeout(11000),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      let inline = null;
      for (const p of parts) {
        if (p?.inlineData?.data) {
          inline = p.inlineData;
          break;
        }
      }
      const b64 = inline?.data;
      if (!b64) continue;
      const bytes = base64ToUint8Array(b64);
      const isRiff =
        bytes.length > 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46;
      const wavBytes = isRiff
        ? bytes
        : pcmToWav(
            bytes,
            (() => {
              const rateMatch = String(inline?.mimeType || "").match(/rate=(\d+)/);
              return rateMatch ? Number(rateMatch[1]) : 24000;
            })()
          );
      try {
        await caches.default.put(
          cacheKey,
          new Response(wavBytes, {
            headers: {
              "Content-Type": "audio/wav",
              "Cache-Control": "public, max-age=86400",
            },
          })
        );
      } catch {
        // ignore cache write errors
      }
      return { bytes: wavBytes, cacheStatus: "MISS" };
    } catch {
      // try next model
    }
  }
  return null;
}

async function sendVoiceReply(env, chatId, rawText) {
  const speechText = cleanTextForSpeech(rawText);
  if (!speechText || speechText.length < 2) return;

  await sendAction(env, chatId, "record_voice");
  const ttsRes = await synthesizeGeminiWav(env, rawText, env.GEMINI_VOICE || "Puck");
  let audioBytes = ttsRes?.bytes || null;
  let mimeType = "audio/wav";
  let fileName = "mitra.wav";

  if (!audioBytes) {
    try {
      const shortText = speechText.slice(0, 190);
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(shortText)}&tl=hi&client=tw-ob`;
      const res = await fetch(ttsUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
      if (res.ok) {
        audioBytes = new Uint8Array(await res.arrayBuffer());
        mimeType = "audio/mpeg";
        fileName = "mitra.mp3";
      }
    } catch {
      return;
    }
  }

  if (!audioBytes) return;

  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("title", "Mitra");
    form.append("audio", new Blob([audioBytes], { type: mimeType }), fileName);
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendAudio`, {
      method: "POST",
      body: form,
    });
  } catch {
    // ignore upload error
  }
}

async function generateAndSendImage(env, chatId, userText) {
  await sendAction(env, chatId, "upload_photo");
  await sendTelegram(env, chatId, "Photo/Diagram bana raha hoon, bas 5 second...");
  try {
    const promptSys =
      "Convert the user's request into a crisp English image generation prompt (max 60 words). Return ONLY the prompt.";
    const engPrompt = (await callSmartLlm(env, "groq", promptSys, userText, false))
      .replace(/["\n]/g, " ")
      .trim()
      .slice(0, 400);
    const aiRes = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", {
      prompt: engPrompt || userText,
      num_steps: 4,
    });
    if (!aiRes?.image) {
      await sendTelegram(env, chatId, "Image nahi ban payi, ek baar dobara try karo.");
      return;
    }
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", "Yeh lo bhai! Kuch change karwana ho toh bol dena.");
    form.append("photo", new Blob([base64ToUint8Array(aiRes.image)], { type: "image/jpeg" }), "mitra.jpg");
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, { method: "POST", body: form });
  } catch (e) {
    await sendTelegram(env, chatId, `Image error: ${e.message}`);
  }
}

// -------------------- GITHUB SKILL FETCHER --------------------
async function fetchGithubSkill(rawUrl) {
  const cleanUrl = rawUrl.replace(/[)>.,]+$/, "");
  const urlsToTry = [];
  let skillName = "custom-skill";

  if (cleanUrl.includes("raw.githubusercontent.com")) {
    urlsToTry.push(cleanUrl);
    const parts = cleanUrl.split("/");
    skillName = (parts[parts.length - 2] || parts[parts.length - 1] || "skill").replace(/\.md$/i, "");
  } else if (cleanUrl.includes("github.com/")) {
    const match = cleanUrl.match(/github\.com\/([^/]+)\/([^/]+)(?:\/(blob|tree)\/([^/]+)\/(.+))?/i);
    if (match) {
      const [, user, repo, type, branch, path] = match;
      const cleanRepo = repo.replace(/\.git$/i, "");
      if (type === "blob" && path) {
        urlsToTry.push(`https://raw.githubusercontent.com/${user}/${cleanRepo}/${branch}/${path}`);
        skillName = (path.split("/").pop() || cleanRepo).replace(/\.md$/i, "");
      } else if (type === "tree" && path) {
        urlsToTry.push(`https://raw.githubusercontent.com/${user}/${cleanRepo}/${branch}/${path}/SKILL.md`);
        urlsToTry.push(`https://raw.githubusercontent.com/${user}/${cleanRepo}/${branch}/${path}/README.md`);
        skillName = path.split("/").pop() || cleanRepo;
      } else {
        urlsToTry.push(`https://raw.githubusercontent.com/${user}/${cleanRepo}/main/SKILL.md`);
        urlsToTry.push(`https://raw.githubusercontent.com/${user}/${cleanRepo}/master/SKILL.md`);
        urlsToTry.push(`https://raw.githubusercontent.com/${user}/${cleanRepo}/main/README.md`);
        urlsToTry.push(`https://raw.githubusercontent.com/${user}/${cleanRepo}/master/README.md`);
        skillName = cleanRepo;
      }
    }
  }

  for (const url of urlsToTry) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "Mitra-Bot" } });
      if (res.ok) {
        const content = await res.text();
        if (content && content.trim().length > 20) {
          const needsLocalPC = /(pip install|requirements\.txt|python3?\s+\S+\.py|docker|npm install|apt-get)/i.test(content);
          return {
            ok: true,
            name: skillName.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 25) || "skill",
            content: content.trim(),
            needsLocalPC,
          };
        }
      }
    } catch {
      // try next URL
    }
  }
  return { ok: false };
}

async function installGithubUrl(env, chatId, url) {
  await sendTelegram(env, chatId, "GitHub repo check kar raha hoon...");
  const fetched = await fetchGithubSkill(url);
  if (!fetched.ok) {
    await sendTelegram(env, chatId, "Is GitHub link mein koi readable SKILL.md ya README.md nahi mili.");
    return;
  }
  const descMatch = fetched.content.match(/description:\s*(.+)/i);
  const trigger = descMatch ? descMatch[1].trim().slice(0, 120) : `Jab user '${fetched.name}' se juda kaam maange`;
  const saved = await kvGetJson(env, "skills", {});
  saved[fetched.name] = { trigger, prompt: fetched.content.slice(0, 3000) };
  await kvPutJson(env, "skills", saved);

  let msg = `✅ **${fetched.name}** skill install ho gayi!\nAb jab bhi isse juda kaam bologe, main khud use kar lunga.`;
  if (fetched.needsLocalPC) {
    msg += `\n\n⚠️ **Note:** Is repo mein Python/PC scripts hain—cloud par local code nahi chalega, par main iske rules aur workflow follow karunga.`;
  }
  await sendTelegram(env, chatId, msg, true);
}

// -------------------- HELPERS --------------------
async function fetchPageHash(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return "";
  const html = await res.text();
  const clean = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 8000);
  // FNV-1a 32-bit hash + length fingerprint
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(16)}_${clean.length}`;
}

// -------------------- HYBRID MEMORY (BM25-LITE + RECENCY) & SECURITY HELPERS --------------------
const HINGLISH_STOP = new Set([
  "hai", "hain", "ho", "tha", "the", "thi", "ka", "ki", "ke", "ko", "me", "mein", "par", "pe",
  "se", "ne", "or", "aur", "ya", "kya", "kaise", "kab", "kahan", "kyon", "kyu", "batao", "karo",
  "karde", "kardo", "please", "sir", "ji", "mera", "meri", "mere", "main", "mujhe", "muje", "ye",
  "yeh", "wo", "woh", "ek", "is", "us", "to", "bhi", "nahi", "na", "and", "for", "with", "that",
  "this", "from", "you", "your", "are", "was", "have", "has", "can", "will", "not", "but",
]);

function factText(f) {
  return typeof f === "string" ? f : String(f?.text || "");
}

function factTs(f) {
  return typeof f === "object" && f && Number(f.ts) > 0 ? Number(f.ts) : 0;
}

function tokenizeQuery(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !HINGLISH_STOP.has(w));
}

function rankMemories(items, query, topK = 10) {
  if (!Array.isArray(items) || !items.length) return [];
  const qTokens = tokenizeQuery(query);
  if (!qTokens.length) return items.slice(-topK);
  const docs = items.map((it) => tokenizeQuery(it.text));
  const N = docs.length;
  const avgdl = docs.reduce((a, d) => a + d.length, 0) / Math.max(1, N);
  const df = new Map();
  for (const t of new Set(qTokens)) {
    let count = 0;
    for (const d of docs) if (d.includes(t)) count++;
    df.set(t, count);
  }
  const now = Date.now();
  const scored = items.map((item, idx) => {
    const d = docs[idx];
    const dl = d.length || 1;
    let bm25 = 0;
    for (const t of qTokens) {
      let tf = 0;
      for (const w of d) if (w === t) tf++;
      if (!tf) continue;
      const docFreq = df.get(t) || 0;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
      bm25 += idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (dl / Math.max(1, avgdl)))));
    }
    const ageDays = item.ts ? Math.max(0, (now - item.ts) / 86400000) : 30;
    const recency = 0.65 + 0.35 * Math.exp((-Math.LN2 / 30) * ageDays);
    return { item, score: bm25 * recency };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .filter((s, i) => s.score > 0 || i < 3)
    .slice(0, topK)
    .map((s) => s.item);
}

function selectTopSkills(promptSkills, userText, max = 2) {
  const entries = Object.entries(promptSkills || {});
  const qTokens = new Set(tokenizeQuery(userText));
  if (!qTokens.size) return [];
  const scored = entries.map(([name, skill]) => {
    const hay = tokenizeQuery(`${name.replace(/[-_]/g, " ")} ${skill?.trigger || ""}`);
    let score = 0;
    for (const t of hay) if (qTokens.has(t)) score++;
    return { entry: [name, skill], score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((s) => s.entry);
}

function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const host = u.hostname.toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return false;
    if (host === "::1" || host.startsWith("[::1]") || host.startsWith("[fc") || host.startsWith("[fd") || host.startsWith("[fe80")) return false;
    return true;
  } catch {
    return false;
  }
}

async function isAuthorizedLaxAsync(request, env) {
  // FAIL CLOSED when secret is unset
  if (!env.LAX_API_KEY) return false;
  const auth = request.headers.get("Authorization") || "";
  return timingSafeEqualHash(auth, `Bearer ${env.LAX_API_KEY}`);
}

async function timingSafeEqualHash(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a || ""))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b || ""))),
  ]);
  const ua = new Uint8Array(ha);
  const ub = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

async function getPromptSkills(env) {
  const saved = await kvGetJson(env, "skills", null);
  return saved ? { ...DEFAULT_PROMPT_SKILLS, ...saved } : { ...DEFAULT_PROMPT_SKILLS };
}

function formatForTelegram(text) {
  let s = String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  s = s.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, "<pre>$1</pre>");
  s = s.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  s = s.replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>");
  s = s.replace(/^-{3,}$/gm, "──────────");
  s = s.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  s = s.replace(/^\s*[\*-]\s+/gm, "• ");
  return s.slice(0, 3950);
}

function cleanTextForSpeech(text) {
  return String(text || "")
    .replace(/^🎙️\s*".*?"\s*/s, "")
    .replace(/```[\s\S]*?```/g, " Code screen par bhej diya hai. ")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ")
    .replace(/[*_`#~•|─]/g, " ")
    .replace(/\n+/g, ". ")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2500);
}

async function sendTelegram(env, chatId, text, withSpeaker = false) {
  if (!env.TELEGRAM_BOT_TOKEN) return false;
  const full = String(text || "Done.");
  const chunks = [];
  for (let i = 0; i < full.length; i += 3800) chunks.push(full.slice(i, i + 3800));
  let allOk = true;
  for (let idx = 0; idx < chunks.length; idx++) {
    const isLast = idx === chunks.length - 1;
    const replyMarkup =
      withSpeaker && isLast
        ? { inline_keyboard: [[{ text: "🔊 Suno", callback_data: "speak" }]] }
        : undefined;
    try {
      const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: formatForTelegram(chunks[idx]),
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        const fb = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: chunks[idx].replace(/[*#`]/g, "").slice(0, 3950),
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!fb.ok) allOk = false;
      }
    } catch {
      allOk = false;
    }
  }
  return allOk;
}

async function answerCallback(env, callbackQueryId, text = "") {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
  });
}

async function sendAction(env, chatId, action = "typing") {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendChatAction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, action }),
  });
}

function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function pcmToWav(pcmBytes, sampleRate = 24000) {
  const wavHeader = new ArrayBuffer(44);
  const view = new DataView(wavHeader);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.length, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcmBytes.length, true);

  const wav = new Uint8Array(44 + pcmBytes.length);
  wav.set(new Uint8Array(wavHeader), 0);
  wav.set(pcmBytes, 44);
  return wav;
}

async function kvGetJson(env, key, fallback) {
  if (!env.MITRA_KV) return fallback;
  try {
    const val = await env.MITRA_KV.get(key, "json");
    return val ?? fallback;
  } catch {
    return fallback;
  }
}

async function kvPutJson(env, key, value) {
  if (!env.MITRA_KV) return;
  await env.MITRA_KV.put(key, JSON.stringify(value));
}

function getIstNowString() {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().replace("Z", "+05:30");
}

function formatIstReadable(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} IST`;
}

function parseDueMs(raw) {
  if (!raw) return NaN;
  let s = String(raw).trim().replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, "$1T$2");
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(s)) s += "+05:30";
  return Date.parse(s);
}

function extractJson(text) {
  if (!text) return null;
  const cleaned = String(text).replace(/```json/gi, "").replace(/```/g, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyGithubSignature(secret, rawBody, headerSig) {
  if (!headerSig.startsWith("sha256=")) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const hex = [...new Uint8Array(sigBuf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return timingSafeEqual(`sha256=${hex}`, headerSig.toLowerCase());
}
