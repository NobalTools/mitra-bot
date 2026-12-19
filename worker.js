const DEFAULT_SKILLS = {
  review: {
    trigger: "Jab user kisi product ka review, pros/cons, ya kharidna chahiye ya nahi pooche",
    prompt: "Tum ek honest product reviewer ho. Paid hype ignore karo aur seedha BUY / CAUTION / SKIP verdict, asli pros, cons aur alternative Hinglish mein do.",
  },
  price: {
    trigger: "Jab user kisi product ka sasta rate, best deal, coupon, ya price comparison pooche",
    prompt: "Tum India ke best deal finder ho. Amazon.in, Flipkart, Vijay Sales, Croma compare karke lowest final price, bank/UPI offers aur stock status Hinglish mein batao.",
  },
};

// --- HELPERS ---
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

// Gemini TTS raw PCM (24kHz, 16-bit, Mono) ko playable WAV mein badalna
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

function cleanTextForSpeech(text) {
  return text
    .replace(/```[\s\S]*?```/g, " Code screen par bhej diya hai. ")
    .replace(/—\s*(⚡|🚀|✨|👁️|🌐|📄).*$/gm, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#~•]/g, "")
    .replace(/\n+/g, ". ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 450);
}

// --- KV STORAGE ---
async function getKVJson(env, key, fallback) {
  if (!env.MITRA_KV) return fallback;
  try {
    const data = await env.MITRA_KV.get(key, "json");
    return data ?? fallback;
  } catch (e) {
    return fallback;
  }
}

async function putKVJson(env, key, value) {
  if (!env.MITRA_KV) return;
  try {
    await env.MITRA_KV.put(key, JSON.stringify(value));
  } catch (e) {}
}

async function getSkills(env) {
  const saved = await getKVJson(env, "skills", null);
  return saved ? { ...DEFAULT_SKILLS, ...saved } : { ...DEFAULT_SKILLS };
}

async function isVoiceEnabled(env, chatId) {
  if (!env.MITRA_KV) return true;
  try {
    return (await env.MITRA_KV.get(`voice_${chatId}`)) !== "off";
  } catch (e) {
    return true;
  }
}

// --- TELEGRAM API ---
async function sendMsg(env, chatId, text) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000) }),
  });
}

async function sendAction(env, chatId, action = "typing") {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendChatAction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, action }),
  });
}

// 1. VOICE SUNNA (Groq Whisper Free)
async function transcribeVoice(env, fileId) {
  if (!env.GROQ_API_KEY) return "";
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
  } catch (e) {
    return "";
  }
}

// 2. VOICE BOLNA (Gemini Free Male Voice 'Puck' -> Google TTS Backup)
async function sendVoiceReply(env, chatId, rawText) {
  const speechText = cleanTextForSpeech(rawText);
  if (!speechText || speechText.length < 2) return;

  await sendAction(env, chatId, "record_voice");
  let audioBytes = null;
  let mimeType = "audio/wav";
  let fileName = "mitra.wav";

  // Primary: Gemini Free TTS (Male: Puck)
  if (env.GEMINI_API_KEY) {
    try {
      const voiceName = env.GEMINI_VOICE || "Puck";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${env.GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `Read this naturally like a friendly Indian friend: ${speechText}` }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName } },
              },
            },
          }),
          signal: AbortSignal.timeout(18000),
        }
      );
      if (res.ok) {
        const data = await res.json();
        const b64 = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (b64) {
          audioBytes = pcmToWav(base64ToUint8Array(b64), 24000);
        }
      }
    } catch (e) {}
  }

  // Backup: Free Google Translate TTS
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
    } catch (e) {}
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
  } catch (e) {}
}

// 3. FREE PHOTO / DIAGRAM GENERATOR (Workers AI - Flux)
async function generateAndSendImage(env, chatId, userText) {
  if (!env.AI) {
    await sendMsg(env, chatId, "❌ Cloudflare mein Workers AI binding (AI) nahi lagi hai.");
    return;
  }
  await sendAction(env, chatId, "upload_photo");
  await sendMsg(env, chatId, "🎨 Photo/Diagram bana raha hoon, bas 5 second...");

  const promptSys =
    "Convert the user's request into a crisp English image generation prompt (max 60 words). For diagrams, specify clean labeled technical illustration style. Return ONLY the prompt.";
  const promptRes = await callAI(env, promptSys, [], userText, false, false);
  const engPrompt = (promptRes.reply || userText).replace(/["\n]/g, " ").trim().slice(0, 400);

  try {
    const aiRes = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", {
      prompt: engPrompt,
      num_steps: 4,
    });
    if (!aiRes?.image) {
      await sendMsg(env, chatId, "❌ Image nahi ban payi, ek baar dobara try karo.");
      return;
    }
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", "🎨 Yeh lo bhai! Kuch change karwana ho toh bol dena.");
    form.append("photo", new Blob([base64ToUint8Array(aiRes.image)], { type: "image/jpeg" }), "mitra.jpg");
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, { method: "POST", body: form });
  } catch (e) {
    await sendMsg(env, chatId, `❌ Image error: ${e.message}`);
  }
}

// 4. GEMINI (Live Search / Vision / PDF)
async function callGemini(env, sys, history, userText, useSearch = false, inlineFile = null) {
  if (!env.GEMINI_API_KEY) return { reply: "", usedModel: "" };
  try {
    const model = env.GEMINI_MODEL || "gemini-2.5-flash";
    const userParts = [{ text: userText }];
    if (inlineFile) userParts.push({ inline_data: inlineFile });

    const contents = [
      ...history.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
      { role: "user", parts: userParts },
    ];

    const body = { system_instruction: { parts: [{ text: sys }] }, contents };
    if (useSearch) body.tools = [{ google_search: {} }];

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(22000),
      }
    );
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const reply = parts.map((p) => p.text || "").join("").trim();
    const label = inlineFile
      ? inlineFile.mime_type.includes("pdf")
        ? "📄 Gemini PDF Reader"
        : "👁️ Gemini Vision"
      : useSearch
      ? "🌐 Gemini Live Search"
      : "✨ Gemini";
    return { reply, usedModel: reply ? label : "" };
  } catch (e) {
    return { reply: "", usedModel: "" };
  }
}

// 5. 3-BRAIN AI CALLER
async function callAI(env, sys, history, userText, isHeavy = false, needsLiveSearch = false) {
  if (needsLiveSearch && env.GEMINI_API_KEY) {
    const searchRes = await callGemini(env, sys, history, userText, true);
    if (searchRes.reply) return searchRes;
  }

  let reply = "";
  let usedModel = "";
  const claudeModel = isHeavy ? env.CLAUDE_SMART_MODEL || "auto" : env.CLAUDE_FAST_MODEL || "auto";
  const openAIMessages = [{ role: "system", content: sys }, ...history, { role: "user", content: userText }];

  if (env.OPUS_BASE_URL && env.OPUS_API_KEY) {
    try {
      const res = await fetch(`${env.OPUS_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OPUS_API_KEY}` },
        body: JSON.stringify({ model: claudeModel, messages: openAIMessages }),
        signal: AbortSignal.timeout(16000),
      });
      reply = (await res.json())?.choices?.[0]?.message?.content || "";
      if (reply) usedModel = `⚡ FreeLLM (${claudeModel})`;
    } catch (e) {}
  }

  if (!reply && env.GROQ_API_KEY) {
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GROQ_API_KEY}` },
        body: JSON.stringify({ model: env.GROQ_MODEL || "openai/gpt-oss-120b", messages: openAIMessages }),
        signal: AbortSignal.timeout(14000),
      });
      reply = (await res.json())?.choices?.[0]?.message?.content || "";
      if (reply) usedModel = "🚀 Groq";
    } catch (e) {}
  }

  if (!reply && env.GEMINI_API_KEY) {
    return await callGemini(env, sys, history, userText, false);
  }
  return { reply, usedModel };
}

// 6. GITHUB SKILL FETCHER + COMPATIBILITY CHECKER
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
    } catch (e) {}
  }
  return { ok: false };
}

async function installGithubUrl(env, chatId, url) {
  await sendMsg(env, chatId, "⏳ GitHub repo check kar raha hoon...");
  const fetched = await fetchGithubSkill(url);
  if (!fetched.ok) {
    await sendMsg(env, chatId, "❌ Is GitHub link mein koi readable SKILL.md ya README.md nahi mili.");
    return;
  }
  const descMatch = fetched.content.match(/description:\s*(.+)/i);
  const trigger = descMatch ? descMatch[1].trim().slice(0, 120) : `Jab user '${fetched.name}' se juda kaam maange`;
  const saved = await getKVJson(env, "skills", {});
  saved[fetched.name] = { trigger, prompt: fetched.content.slice(0, 3000) };
  await putKVJson(env, "skills", saved);

  let msg = `✅ '${fetched.name}' skill install ho gayi!\nAb jab bhi isse juda kaam bologe, main khud use kar lunga.`;
  if (fetched.needsLocalPC) {
    msg += `\n\n⚠️ Note: Is repo mein Python/PC scripts hain—cloud par local code nahi chalega, par main iske saare rules aur workflow 100% follow karunga.`;
  }
  await sendMsg(env, chatId, msg);
  if (await isVoiceEnabled(env, chatId)) {
    await sendVoiceReply(env, chatId, `Done bhai! ${fetched.name} skill install ho gayi hai.`);
  }
}

export default {
  // DAILY MORNING REMINDER (Cloudflare Cron Trigger)
  async scheduled(event, env, ctx) {
    if (!env.MITRA_KV) return;
    const ownerChatId = await env.MITRA_KV.get("owner_chat_id");
    if (!ownerChatId) return;

    const projects = await getKVJson(env, `proj_${ownerChatId}`, {});
    const notes = await getKVJson(env, `notes_${ownerChatId}`, []);
    const projList = Object.entries(projects)
      .map(([k, v]) => `• ${k}: ${v}`)
      .join("\n");
    const noteList = notes.slice(-5).map((n) => `• ${n}`).join("\n");

    if (!projList && !noteList) return;
    let msg = "🌅 Good Morning bhai! Aaj ka quick update:\n\n";
    if (projList) msg += `📌 Active Projects:\n${projList}\n\n`;
    if (noteList) msg += `📝 Recent Notes / Hisaab:\n${noteList}`;
    await sendMsg(env, ownerChatId, msg);
  },

  async fetch(request, env) {
    if (request.method !== "POST") return new Response("Mitra Super-Agent is live!", { status: 200 });

    try {
      const update = await request.json();
      const message = update.message;
      if (!message || (!message.text && !message.photo && !message.voice && !message.document)) {
        return new Response("OK", { status: 200 });
      }

      const chatId = message.chat.id;
      if (env.MITRA_KV) await env.MITRA_KV.put("owner_chat_id", String(chatId));

      const hasPhoto = Boolean(message.photo?.length);
      const hasVoice = Boolean(message.voice?.file_id);
      const hasDoc = Boolean(message.document?.file_id);
      let userText = (message.text || message.caption || "").trim();

      if (hasVoice) {
        await sendAction(env, chatId, "typing");
        userText = await transcribeVoice(env, message.voice.file_id);
        if (!userText) {
          await sendMsg(env, chatId, "❌ Awaaz clear nahi sunayi di, ek baar dobara bol do.");
          return new Response("OK", { status: 200 });
        }
      }

      const lowerText = userText.toLowerCase();

      // 0. VOICE TOGGLE
      if (/(awaaz|voice|bolna).*(band|off|roko|mat)|sirf text|chup ho/i.test(userText)) {
        if (env.MITRA_KV) await env.MITRA_KV.put(`voice_${chatId}`, "off");
        await sendMsg(env, chatId, "🔇 Awaaz band kar di hai. Ab sirf text mein jawab dunga.");
        return new Response("OK", { status: 200 });
      }
      if (/(awaaz|voice|bolkar).*(chalu|on|start|shuru)/i.test(userText)) {
        if (env.MITRA_KV) await env.MITRA_KV.put(`voice_${chatId}`, "on");
        const msg = "🔊 Awaaz chalu ho gayi! Ab text ke saath bolkar bhi bataunga.";
        await sendMsg(env, chatId, msg);
        await sendVoiceReply(env, chatId, msg);
        return new Response("OK", { status: 200 });
      }

      // 1. MEMORY CLEAR
      if (userText === "/clear" || /(memory|purani baat|chat).*(clear|saaf|bhool|reset|delete)/i.test(userText)) {
        if (env.MITRA_KV) await env.MITRA_KV.delete(`mem_${chatId}`);
        await sendMsg(env, chatId, "🧹 Chat memory saaf kar di! (Aapke saved Projects aur Notes safe hain.)");
        return new Response("OK", { status: 200 });
      }

      // 2. PERMANENT PROJECT MEMORY (Save / Update / View)
      if (/(project).*(save|update|add|likh|note|status|done|baki)/i.test(userText) && !/(kitna|kahan|dikhao|batao|list)/i.test(userText)) {
        const projects = await getKVJson(env, `proj_${chatId}`, {});
        const extSys = `Extract project name and short status update from user text. Return ONLY JSON: {"name":"ProjectName","status":"Short Hinglish status (done & pending)"}`;
        const res = await callAI(env, extSys, [], userText, false, false);
        try {
          const parsed = JSON.parse(res.reply.match(/\{[\s\S]*\}/)[0]);
          if (parsed.name && parsed.status) {
            projects[parsed.name] = parsed.status;
            await putKVJson(env, `proj_${chatId}`, projects);
            const msg = `📌 Project save ho gaya!\n• ${parsed.name}: ${parsed.status}`;
            await sendMsg(env, chatId, msg);
            if (await isVoiceEnabled(env, chatId)) await sendVoiceReply(env, chatId, `Done bhai, ${parsed.name} ka update save kar liya hai.`);
            return new Response("OK", { status: 200 });
          }
        } catch (e) {}
      }

      // 3. QUICK HISAAB / NOTES TRACKER
      if (/^(note|hisaab|hisab|kharcha|remind|yaad rakh)/i.test(userText) || /(note kar|hisaab likh|kharcha likh|yaad rakhna)/i.test(userText)) {
        const notes = await getKVJson(env, `notes_${chatId}`, []);
        const dateStr = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
        notes.push(`[${dateStr}] ${userText}`);
        await putKVJson(env, `notes_${chatId}`, notes.slice(-30));
        await sendMsg(env, chatId, `📝 Note/Hisaab save ho gaya!\nTotal saved: ${notes.length}`);
        if (await isVoiceEnabled(env, chatId)) await sendVoiceReply(env, chatId, "Save kar liya bhai.");
        return new Response("OK", { status: 200 });
      }
      if (/(mera|saara|sara|all)\s*(hisaab|hisab|kharcha|notes?)\s*(dikhao|batao|list)/i.test(userText)) {
        const notes = await getKVJson(env, `notes_${chatId}`, []);
        const msg = notes.length ? `📝 Aapke saved Notes & Hisaab:\n\n${notes.map((n, i) => `${i + 1}. ${n}`).join("\n")}` : "Abhi koi note ya hisaab save nahi hai.";
        await sendMsg(env, chatId, msg);
        return new Response("OK", { status: 200 });
      }

      // 4. VOICE SE "WOH WALI / PEHLI WALI REPO INSTALL KARDO"
      if (/(pehli|dusri|teesri|woh|wo|yeh|ye|abhi wali|upar wali|first|second).*(repo|skill|link).*(install|daal|dal|add|laga)/i.test(userText) && !userText.includes("http")) {
        const lastRepos = await getKVJson(env, `repos_${chatId}`, []);
        if (lastRepos.length > 0) {
          let idx = 0;
          if (/(dusri|doosri|second|2nd)/i.test(userText) && lastRepos[1]) idx = 1;
          else if (/(teesri|third|3rd)/i.test(userText) && lastRepos[2]) idx = 2;
          await installGithubUrl(env, chatId, lastRepos[idx]);
          return new Response("OK", { status: 200 });
        }
      }

      // 5. DIRECT GITHUB LINK INSTALL
      const githubMatch = userText.match(/https?:\/\/(?:www\.)?(?:github\.com|raw\.githubusercontent\.com)\/\S+/i);
      if (githubMatch && /(install|add|daal|dal|laga|save|jod|skill)/i.test(userText)) {
        await installGithubUrl(env, chatId, githubMatch[0]);
        return new Response("OK", { status: 200 });
      }

      // 6. SKILLS LIST & DELETE
      if (userText === "/skills" || (!/(bana|create|hata|delete|install)/i.test(userText) && /(meri|saari|all|konsi)\s+skills?|skills?\s+(dikhao|batao|list)/i.test(userText))) {
        const skills = await getSkills(env);
        const list = Object.entries(skills).map(([n, s]) => `• ${n} — ${s.trigger}`).join("\n");
        await sendMsg(env, chatId, `🧠 Active Skills:\n\n${list}`);
        return new Response("OK", { status: 200 });
      }
      if (userText.startsWith("/delskill ") || (/skill/i.test(userText) && /(hata|delete|remove|nikal)/i.test(userText))) {
        const saved = await getKVJson(env, "skills", {});
        const found = Object.keys(saved).find((n) => lowerText.includes(n.toLowerCase()));
        if (found) {
          delete saved[found];
          await putKVJson(env, "skills", saved);
          await sendMsg(env, chatId, `🗑️ '${found}' skill hata di hai.`);
        } else {
          await sendMsg(env, chatId, "❌ Yeh custom skill nahi mili.");
        }
        return new Response("OK", { status: 200 });
      }

      // 7. DESI AUTO SKILL CREATOR
      if (!hasPhoto && !hasDoc && !userText.startsWith("/") && !userText.includes("http") && /skill/i.test(userText) && /(bana|create|taiyar|likh|add|save|jod|nayi)/i.test(userText)) {
        await sendAction(env, chatId, "typing");
        await sendMsg(env, chatId, "🛠️ Nayi skill design kar raha hoon...");
        const creatorSys = `Tum AI Skill Architect ho. Sirf valid JSON return karo: {"name":"short_name","trigger":"kab chalegi","prompt":"detailed instructions"}`;
        const aiResult = await callAI(env, creatorSys, [], userText, true, false);
        try {
          const parsed = JSON.parse(aiResult.reply.match(/\{[\s\S]*\}/)[0]);
          const cleanName = String(parsed.name).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 25);
          const saved = await getKVJson(env, "skills", {});
          saved[cleanName] = { trigger: parsed.trigger, prompt: parsed.prompt.slice(0, 3000) };
          await putKVJson(env, "skills", saved);
          await sendMsg(env, chatId, `✅ '${cleanName}' skill save ho gayi!\n📌 Kab chalegi: ${parsed.trigger}`);
          if (await isVoiceEnabled(env, chatId)) await sendVoiceReply(env, chatId, `Done bhai, ${cleanName} skill save ho gayi hai.`);
          return new Response("OK", { status: 200 });
        } catch (e) {}
      }

      // 8. PHOTO / DIAGRAM GENERATOR
      if (!hasPhoto && !hasDoc && !userText.startsWith("/") && (/(photo|image|diagram|poster|logo|sketch).*(banao|bana|dikhao|bhejo|create|generate)/i.test(userText) || /(banao|bana|dikhao|create|generate).*(photo|image|diagram|poster|logo|sketch)/i.test(userText))) {
        await generateAndSendImage(env, chatId, userText);
        return new Response("OK", { status: 200 });
      }

      // 9. WEBSITE / ARTICLE LINK SUMMARY
      const webLink = userText.match(/https?:\/\/(?!github\.com|raw\.githubusercontent\.com)\S+/i);
      if (webLink && !hasPhoto && !hasDoc) {
        await sendAction(env, chatId, "typing");
        try {
          const pageRes = await fetch(webLink[0], { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) });
          const html = await pageRes.text();
          const cleanText = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 6000);
          if (cleanText.length > 100) {
            userText = `${userText}\n\n[Website Content Summary ke liye]:\n${cleanText}`;
          }
        } catch (e) {}
      }

      // 10. /debug
      if (userText === "/debug") {
        let r = "🔍 Mitra Super-Agent Status:\n\n";
        r += `KV Memory: ${env.MITRA_KV ? "✅ Connected" : "❌ Missing"}\n`;
        r += `Workers AI (Images): ${env.AI ? "✅ Connected" : "❌ Missing"}\n`;
        r += `Voice Sunna (Groq): ${env.GROQ_API_KEY ? "✅ Ready" : "❌ Missing"}\n`;
        r += `Voice Bolna (Gemini Puck): ${env.GEMINI_API_KEY ? "✅ Ready" : "⚠️ Google Fallback"}\n`;
        r += `Live Search / Vision / PDF: ${env.GEMINI_API_KEY ? "✅ Ready" : "❌ Missing"}`;
        await sendMsg(env, chatId, r);
        return new Response("OK", { status: 200 });
      }

      await sendAction(env, chatId, "typing");

      // SYSTEM PROMPT + PERMANENT PROJECTS + SKILLS
      const skills = await getSkills(env);
      const projects = await getKVJson(env, `proj_${chatId}`, {});
      const projContext = Object.keys(projects).length
        ? `\n\nUser ke Permanent Projects:\n${Object.entries(projects).map(([k, v]) => `- ${k}: ${v}`).join("\n")}`
        : "";

      let sys = `Tum Mitra ho—ek warm, smart aur friendly personal Super-Agent.
Rules:
1. Hamesha seedha, bina gyaan diye, natural Hinglish mein dost ki tarah baat karo.
2. Har useful jawab ke end mein 1 chhota smart suggestion ya agla helpful step offer karo.
3. Agar user kisi kaam ke liye best GitHub repo/skill maange, toh real GitHub URLs do aur saaf batao ki kaunsi Mitra mein direct install ho sakti hai (pure prompt/markdown) aur kaunsi mein PC/Python chahiye.${projContext}`;

      const skillsGuide = Object.entries(skills).map(([n, s]) => `- Skill [${n}] (${s.trigger}): ${s.prompt}`).join("\n");
      sys += `\n\nAvailable Skills (match hone par automatically follow karo):\n${skillsGuide}`;

      const history = await getKVJson(env, `mem_${chatId}`, []);
      let reply = "";
      let usedModel = "";

      // PDF / DOCUMENT READER OR PHOTO VISION
      if (hasPhoto || hasDoc) {
        const fileId = hasPhoto ? message.photo[message.photo.length - 1].file_id : message.document.file_id;
        const mimeType = hasPhoto ? "image/jpeg" : message.document.mime_type || "application/pdf";
        const fileRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
        const filePath = (await fileRes.json())?.result?.file_path;
        if (filePath) {
          const buf = await (await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`)).arrayBuffer();
          const promptText = userText || (hasDoc ? "Is document/PDF ko padh kar main points aur summary Hinglish mein batao." : "Is photo mein kya hai? Clear Hinglish mein samjhao.");
          const res = await callGemini(env, sys, history, promptText, false, { mime_type: mimeType, data: arrayBufferToBase64(buf) });
          reply = res.reply;
          usedModel = res.usedModel;
        }
      } else {
        const needsLiveSearch = /(price|rate|sasta|amazon|flipkart|deal|offer|review|news|aaj|today|latest|live|weather|repo|github|best skill|search|kitne ka)/i.test(userText);
        const isHeavy = userText.length > 80 || /code|script|error|fix|compare|plan|detail|banao|likho/i.test(userText);
        const res = await callAI(env, sys, history, userText, isHeavy, needsLiveSearch);
        reply = res.reply;
        usedModel = res.usedModel;
      }

      if (!reply) {
        reply = "Abhi AI server respond nahi kar raha, thodi der baad try karein.";
      } else {
        // Agar reply mein GitHub repo links aaye hain toh save kar lo (voice install ke liye)
        const foundRepos = reply.match(/https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^\s)\]]+)?/gi);
        if (foundRepos?.length) {
          await putKVJson(env, `repos_${chatId}`, [...new Set(foundRepos)].slice(0, 5));
        }

        const updatedHistory = [
          ...history,
          { role: "user", content: hasPhoto ? `[Photo] ${userText}` : hasDoc ? `[PDF/Doc] ${userText}` : userText },
          { role: "assistant", content: reply },
        ];
        await putKVJson(env, `mem_${chatId}`, updatedHistory.slice(-10));

        const heardPrefix = hasVoice ? `🎙️ "${userText}"\n\n` : "";
        const finalReply = usedModel ? `${heardPrefix}${reply}\n\n— ${usedModel}` : `${heardPrefix}${reply}`;
        await sendMsg(env, chatId, finalReply);

        if (await isVoiceEnabled(env, chatId)) {
          await sendVoiceReply(env, chatId, reply);
        }
        return new Response("OK", { status: 200 });
      }

      await sendMsg(env, chatId, reply);
      return new Response("OK", { status: 200 });
    } catch (e) {
      return new Response("OK", { status: 200 });
    }
  },
};
