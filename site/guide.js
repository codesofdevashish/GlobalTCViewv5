/* GlobalTCView guide: a static assistant (no AI service) that answers from what the site already knows,
   a guided tour, quick quizzes and the "could a cyclone form here?" game. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (tag, attrs = {}, kids = []) => { const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (v == null || v === false) continue; if (k === "text") n.textContent = v; else n.setAttribute(k, v); }
    for (const k of [].concat(kids)) if (k != null) n.append(k); return n; };
  const S = () => window.TCShell || {}, D = () => (S().data ? S().data() : { ACTIVE: [], CLIMO: null });
  const HI = () => !!(window.I18N && window.I18N.lang === "hi");
  const T = (k, en, v = {}) => { let x = (window.I18N && window.I18N.lang === "hi" && window.I18N.t(k, v, "")) || en; for (const [a, b] of Object.entries(v)) x = x.split(`{${a}}`).join(b); return x; };
  const GH = {                                        // Hindi for the guide's main questions and answers
    now: "अभी क्या हो रहा है?", town: "क्या मेरे शहर की ओर चक्रवात आ रहा है?", form: "चक्रवात कैसे बनता है?", cells: "हैडली, फ़ेरल और ध्रुवीय कोशिकाएँ क्या हैं?",
    enso: "अभी एल नीनो है या ला नीना?", gyre: "समुद्री गायर क्या हैं?", map: "लाइव मानचित्र कैसे इस्तेमाल करें?", tour: "साइट का दौरा करें",
    eye: "चक्रवात की आँख क्या है?", walker: "वॉकर परिसंचरण क्या है?", iod: "हिंद महासागर द्विध्रुव क्या है?", mjo: "MJO क्या है?", shear: "पवन अपरूपण क्या है?",
    ri: "तीव्र सघनता क्या है?", waves: "आज लहरें कितनी ऊँची हैं?", surge: "तूफ़ानी लहर क्या है?", scale: "चक्रवातों का वर्गीकरण कैसे होता है?", data: "डेटा कहाँ से आता है?",
  };
  const GROUP_OF = { now: "today", town: "today", form: "sci", eye: "sci", cells: "sci", walker: "sci", enso: "sci", iod: "sci", mjo: "sci", gyre: "map", shear: "sci",
    ri: "sci", waves: "map", surge: "sci", scale: "sci", map: "map", data: "about", tour: "use" };
  const kmh = (kt) => Math.round(kt * 1.852);

  // ---------------------------------------------------------------- what the guide knows
  const CURRENTS = {
    "gulf stream": ["The Gulf Stream", "A fast, warm current that leaves the Gulf of Mexico, runs up the US east coast and crosses the Atlantic. It carries tropical heat to Europe, which is why western Europe is mild for its latitude. Hurricanes often strengthen over its warm water.", -72, 35],
    kuroshio: ["The Kuroshio", "The Pacific's version of the Gulf Stream: warm water flowing north-east past Taiwan and Japan. Typhoons passing over it can keep their strength further north.", 135, 32],
    agulhas: ["The Agulhas Current", "One of the fastest ocean currents: warm water running south along the east coast of southern Africa. Where it meets the Atlantic it sheds rings of warm water, and giant waves form when storms blow against it.", 32, -30],
    labrador: ["The Labrador Current", "A cold current carrying Arctic water south past Labrador and Newfoundland. Where it meets the Gulf Stream, the clash of cold and warm water makes the fog banks of the Grand Banks, and it carried the iceberg that sank the Titanic.", -55, 50],
    humboldt: ["The Humboldt (Peru) Current", "A cold current flowing north along South America. Winds pull surface water offshore, so cold, nutrient-rich water wells up and feeds one of the richest fisheries on Earth. During El Niño the upwelling weakens and the sea off Peru warms.", -78, -20],
    benguela: ["The Benguela Current", "A cold current with strong upwelling along south-west Africa. It keeps the Namib Desert coast cool and foggy.", 12, -24],
    somali: ["The Somali Current", "It reverses with the monsoon: in summer it races north along Somalia, and upwelling cools the western Arabian Sea, which is one reason fewer cyclones form there in the monsoon.", 50, 6],
    "antarctic circumpolar": ["The Antarctic Circumpolar Current", "The largest current on Earth, flowing eastward all the way round Antarctica and linking the Atlantic, Indian and Pacific oceans.", 0, -55],
  };
  const TOPICS = [
    { id: "now", q: "What's happening now?", keys: ["now", "today", "active", "right now", "toofan", "tufan", "abhi", "cyclone right", "happening", "news", "any storm", "storms today", "अभी"], a: () => {
      const A = (D().ACTIVE || []).slice().sort((a, b) => b.vmax_kt - a.vmax_kt);
      if (!A.length) return { text: HI() ? "इस समय कहीं भी कोई उष्णकटिबंधीय चक्रवात सक्रिय नहीं है। आप लाइव मानचित्र पर आज की हवाएँ और महासागर देख सकते हैं।" : "No tropical cyclones are active anywhere right now. You can still explore today's winds and oceans on the live map.", acts: [[HI() ? "लाइव मानचित्र खोलें" : "Open the live map", () => S().show("map")]] };
      if (HI()) return { text: `${A.length === 1 ? "एक तूफ़ान सक्रिय है।" : `${A.length} तूफ़ान सक्रिय हैं।`} ` + A.slice(0, 4).map((s) => `${s.name}: ${S().className ? S().className(s, s.vmax_kt) : ""}, ${kmh(s.vmax_kt)} किमी/घंटा की हवाएँ, ${S().where ? S().where(s) : s.basin_name}।`).join(" "),
        acts: A.slice(0, 3).map((s) => [`${s.name} दिखाएँ`, async () => { S().show("map"); await S().initMap(); S().stormPanel(s.key); }]) };
      const lines = A.slice(0, 4).map((s) => `${s.name}: ${S().className ? S().className(s, s.vmax_kt) : ""}, winds of ${kmh(s.vmax_kt)} km/h, ${S().where ? S().where(s) : s.basin_name}.`);
      return { text: `${A.length === 1 ? "One storm is" : `${A.length} storms are`} active. ${lines.join(" ")}`,
        acts: A.slice(0, 3).map((s) => [`Show ${s.name}`, async () => { S().show("map"); await S().initMap(); S().stormPanel(s.key); }]) };
    } },
    { id: "town", q: "Is a cyclone coming to my town?", keys: ["my town", "my city", "near me", "coming", "my place", "location", "safe", "hit", "शहर", "मेरे"], a: () => HI() ? ({
      text: "आज पेज पर शहर जाँच का उपयोग करें: अपना शहर चुनें या अपनी जगह साझा करें। यह बताएगा कि अगले पाँच दिनों में कोई तूफ़ान कितना पास आ सकता है, और किस आधिकारिक एजेंसी का पालन करना है। आपकी जगह आपके डिवाइस पर ही रहती है।",
      acts: [["मेरा शहर जाँचें", () => { S().show("today"); setTimeout(() => { const c = $("#city"); if (c) { c.scrollIntoView({ behavior: "smooth", block: "center" }); c.focus({ preventScroll: true }); } }, 80); }]] }) : ({
      text: "Use the town check on the Today page: choose your town or share your location, and it tells you how close any storm may come in the next five days, with the official agency to follow. Your place stays on your device.",
      acts: [["Check my town", () => { S().show("today"); setTimeout(() => { const c = $("#city"); if (c) { c.scrollIntoView({ behavior: "smooth", block: "center" }); c.focus({ preventScroll: true }); } }, 80); }]] }) },
    { id: "form", q: "How does a cyclone form?", keys: ["form", "formation", "born", "ingredient", "cyclones form", "cyclone form", "banta", "bante", "banti", "बनता", "बनते"], a: () => HI() ? ({
      text: "चक्रवात को चार चीज़ें एक साथ चाहिए: ऊर्जा के लिए गर्म समुद्र (लगभग 26.5 °C या अधिक), गहरी परत तक नम हवा, कमज़ोर पवन अपरूपण ताकि तूफ़ान बिखरे नहीं, और भूमध्य रेखा से दूर घूमती हुई शुरुआत। गर्म नम हवा गरज वाले बादलों में ऊपर उठती है, दबाव गिरता है, हवाएँ तेज़ होती हैं और और नम हवा अंदर खींचती हैं।",
      acts: [["सामग्री वाला खेल खेलें", () => S().goto("game")], ["मानचित्र पर गर्म समुद्र दिखाएँ", () => S().goto("sst")]] }) : ({
      text: "A cyclone needs four things together: warm sea (about 26.5 °C or more) to fuel it, moist air through a deep layer, weak vertical wind shear so the storm is not torn apart, and a spinning start away from the equator. Warm moist air rises in thunderstorms, pressure falls, winds speed up and draw in more moist air.",
      acts: [["Play the ingredients game", () => S().goto("game")], ["Show warm sea on the map", () => S().goto("sst")]] }) },
    { id: "eye", q: "What is the eye of a cyclone?", keys: ["eye", "eyewall", "calm"], a: () => ({
      text: "The eye is the calm, often clear centre of a strong cyclone, where air sinks. Around it the eyewall has the strongest winds and heaviest rain. If the wind suddenly stops during a cyclone, it may be the eye passing: stay inside, the wind will return from the other side.",
      acts: [["See the diagram", () => { S().show("learn"); setTimeout(() => $("#l-tc").scrollIntoView({ behavior: "smooth" }), 60); }]] }) },
    { id: "cells", q: "What are the Hadley, Ferrel and polar cells?", keys: ["hadley", "ferrel", "polar cell", "cell", "trade wind", "westerl", "itcz", "circulation", "कोशिका", "हैडली"], a: () => HI() ? ({
      text: "वायुमंडल हर गोलार्ध में तीन बड़े चक्रों में घूमता है। हैडली कोशिका में हवा भूमध्य रेखा के पास (ITCZ में) ऊपर उठती है, ऊँचाई पर ध्रुवों की ओर जाती है, लगभग 30° पर नीचे उतरती है और व्यापारिक पवनों के रूप में लौटती है। 30–60° के बीच फ़ेरल कोशिका पछुआ हवाएँ देती है; ध्रुवीय कोशिका ध्रुवों पर ठंडी हवा नीचे उतारती है।",
      acts: [["मानचित्र पर कोशिकाएँ दिखाएँ", () => S().goto("cells")]] }) : ({
      text: "The atmosphere turns over in three great loops in each hemisphere. In the Hadley cell air rises near the equator (the ITCZ), flows poleward high up, sinks near 30° and returns as the trade winds. The Ferrel cell, 30–60°, gives the westerlies; the polar cell sinks cold air at the poles.",
      acts: [["Show the cells on the map", () => S().goto("cells")]] }) },
    { id: "walker", q: "What is the Walker circulation?", keys: ["walker", "pacific loop", "east-west"], a: () => ({
      text: "Along the equatorial Pacific, trade winds push warm water west; air rises over the warm west Pacific and sinks over the cool east Pacific. During El Niño this loop weakens and its rising branch moves east.",
      acts: [["Show it on the map", () => S().goto("walker")]] }) },
    { id: "enso", q: "Is it El Niño or La Niña now?", keys: ["el nino", "el niño", "la nina", "la niña", "enso", "nino", "नीनो", "नीना"], a: () => { const e = D().CLIMO && D().CLIMO.climate && D().CLIMO.climate.enso;
      if (HI()) return { text: (e ? `अभी ENSO की स्थिति ${e.phase} है: नीनो 3.4 सूचकांक ${e.value > 0 ? "+" : ""}${e.value} °C है (${e.season}, NOAA)। ` : "") + "एल नीनो का मतलब है कि मध्य और पूर्वी भूमध्यरेखीय प्रशांत महासागर कई महीनों तक सामान्य से कम से कम 0.5 °C गर्म रहता है; ला नीना का मतलब 0.5 °C या अधिक ठंडा। ये दुनिया भर में तूफ़ानों और बारिश को प्रभावित करते हैं।",
        acts: [["नीनो 3.4 क्षेत्र दिखाएँ", () => S().goto("nino")]] };
      return { text: (e ? `Right now ENSO is ${e.phase}: the Niño 3.4 index is ${e.value > 0 ? "+" : ""}${e.value} °C (${e.season}, NOAA). ` : "") +
        "El Niño means the central and eastern equatorial Pacific is at least 0.5 °C warmer than normal for several months; La Niña means 0.5 °C or more cooler. They shift storms and rainfall around the world.",
        acts: [["Show the Niño 3.4 region", () => S().goto("nino")]] }; } },
    { id: "iod", q: "What is the Indian Ocean Dipole?", keys: ["iod", "dipole", "indian ocean dipole"], a: () => { const i = D().CLIMO && D().CLIMO.climate && D().CLIMO.climate.iod;
      return { text: `The Indian Ocean Dipole compares sea temperatures in the western and eastern Indian Ocean. A positive dipole (west warmer) tends to bring more rain to East Africa and India.${i ? ` The latest value is ${i.value > 0 ? "+" : ""}${i.value} (${i.phase}).` : ""}`,
        acts: [["Show the dipole boxes", () => S().goto("nino")]] }; } },
    { id: "mjo", q: "What is the MJO?", keys: ["mjo", "madden", "julian"], a: () => { const m = D().CLIMO && D().CLIMO.climate && D().CLIMO.climate.mjo;
      return { text: `The Madden–Julian Oscillation is a pulse of clouds and rain that travels east around the tropics every 30–60 days. Where its wet phase is, cyclones are more likely to form: phases 2–4 favour the Indian Ocean.${m ? ` Right now it is ${m.active ? `in phase ${m.phase}` : "weak"}.` : ""}`, acts: [] }; } },
    { id: "gyre", q: "What are ocean gyres?", keys: ["gyre", "ocean current", "currents", "ocean", "गायर", "धारा"], a: () => HI() ? ({
      text: "हवाएँ समुद्र की सतह पर पाँच विशाल चक्र चलाती हैं, जिन्हें गायर कहते हैं: उत्तरी गोलार्ध में दक्षिणावर्त, दक्षिणी में वामावर्त। उनके पश्चिमी किनारों पर गर्म धाराएँ ध्रुवों की ओर बहती हैं (गल्फ़ स्ट्रीम, कुरोशियो, अगुलहास); पूर्वी किनारों पर ठंडी धाराएँ भूमध्य रेखा की ओर बहती हैं (कैनरी, कैलिफ़ोर्निया, बेंगुएला, हम्बोल्ट)।",
      acts: [["धाराएँ और गायर दिखाएँ", () => S().goto("ocean")]] }) : ({
      text: "Winds drive five great loops of surface currents, the gyres: clockwise in the Northern Hemisphere, anticlockwise in the Southern. Warm currents run poleward on their western sides (Gulf Stream, Kuroshio, Agulhas); cold currents flow towards the equator on their eastern sides (Canary, California, Benguela, Humboldt).",
      acts: [["Show currents and gyres", () => S().goto("ocean")]] }) },
    { id: "shear", q: "What is wind shear?", keys: ["shear"], a: () => ({
      text: "Vertical wind shear is how much the wind changes between the lower and upper atmosphere. Strong shear tilts a storm and blows its top away from its base, so it weakens; under about 10 m/s, storms can strengthen.",
      acts: [["Show shear on the map", async () => { S().show("map"); await S().initMap(); S().setScalar("shear"); }]] }) },
    { id: "ri", q: "What is rapid intensification?", keys: ["rapid", "intensif", "ri", "rapid intensification", "strengthen quickly", "suddenly", "explosive", "interrupted"], a: () => ({
      text: "Rapid intensification is when a storm's winds increase by 30 kt (about 55 km/h) or more in 24 hours. Most of the strongest cyclones go through it, and it is one of the hardest things to forecast. Storm analysis shows an experimental RI chance for each active storm.",
      acts: [["Open storm analysis", () => S().show("analysis")]] }) },
    { id: "waves", q: "How big are the waves today?", keys: ["wave", "sea state", "fisher", "boat", "rough sea"], a: () => ({
      text: "Choose Ocean waves under “Moving lines show” on the live map: the lines move the way waves travel and the colour shows their height. For your own coast, the Today page gives a five-day sea forecast with advice for small boats.",
      acts: [["Show waves", async () => { S().show("map"); await S().flow("waves"); }]] }) },
    { id: "surge", q: "What is storm surge?", keys: ["surge", "flood", "sea rise", "inundat"], a: () => ({
      text: "Storm surge is the rise of the sea pushed onshore by a cyclone's winds and low pressure. It is highest on shallow, low coasts such as the head of the Bay of Bengal, and causes most cyclone deaths there. Storm analysis has an indicative surge index for each storm.",
      acts: [["Open storm analysis", () => S().show("analysis")]] }) },
    { id: "scale", q: "How are cyclones classified?", keys: ["category", "class", "scale", "severe", "imd", "saffir", "strong is"], a: () => ({
      text: "In the North Indian Ocean, IMD classes run from Depression (31–61 km/h) through Cyclonic Storm (62–88 km/h), Severe, Very Severe and Extremely Severe, to Super Cyclonic Storm (222 km/h or more). Elsewhere the Saffir–Simpson scale goes from category 1 (119 km/h) to category 5 (252 km/h or more).",
      acts: [["See the full table", () => { S().show("learn"); setTimeout(() => $("#l-scale").scrollIntoView({ behavior: "smooth" }), 60); }]] }) },
    { id: "map", q: "How do I use the live map?", keys: ["use the map", "live map", "map", "slider", "मानचित्र"], a: () => HI() ? ({
      text: "लाइव मानचित्र पर: पृथ्वी को घुमाने के लिए खींचें, ज़ूम के लिए स्क्रॉल करें या + और − दबाएँ। चुनें कि चलती रेखाएँ क्या दिखाएँ (हवा, लहरें या धाराएँ) और मानचित्र का रंग किससे हो। ऊँचाई स्लाइडर वायुमंडल में ऊपर-नीचे ले जाता है; समय स्लाइडर दो दिन पहले से पाँच दिन आगे तक। किसी भी जगह क्लिक करके वहाँ के मान पढ़ें।",
      acts: [["दौरा शुरू करें", () => tour()]] }) : ({
      text: "On the live map: drag to turn the Earth, scroll or use + and − to zoom. Choose what the moving lines show (wind, waves or currents) and what colours the map. The height slider moves through the atmosphere; the time slider goes from two days ago to five days ahead. Click anywhere to read the values there.",
      acts: [["Take the tour", () => tour()]] }) },
    { id: "data", q: "Where does the data come from?", keys: ["data", "source", "where does the data", "data come"], a: () => ({
      text: "Weather, waves and currents come from NOAA's GFS, WaveWatch III and RTOFS models; storm positions from official advisories (TCVitals); history from IBTrACS; imagery from NASA. It is a research site by Devashish Prakash Singh (Department of Climate Change, IIT Hyderabad), not an official warning service: always follow your national weather service.", acts: [] }) },
    { id: "tour", q: "Take the tour", keys: ["tour", "show me around", "help", "start", "guide me", "दौरा", "मदद"], a: () => ({ text: HI() ? "यह रहा साइट का छोटा दौरा।" : "Here is a quick tour of the site.", acts: [[HI() ? "दौरा शुरू करें" : "Start the tour", () => tour()]] }) },
  ];
  for (const [k, c] of Object.entries(CURRENTS)) TOPICS.push({ id: `cur-${k}`, keys: [k, c[0].toLowerCase()], a: () => ({ text: `${c[0]}: ${c[1]}`,
    acts: [["Show it on the map", async () => { S().show("map"); await S().initMap(); await S().overlay("ocean"); await S().flow("currents"); S().focus(c[2], c[3], 2.2); }]] }) });

  // ---------------------------------------------------------------- the knowledge base (guidekb.js) and its actions
  const KB = window.GUIDE_KB || { groups: {}, topics: [] };
  const GROUPS = Object.assign({ use: ["Using the site", "साइट का उपयोग"] }, KB.groups);
  const scrollTo = (id) => setTimeout(() => { const e = document.getElementById(id); if (!e) return; e.scrollIntoView({ behavior: "smooth", block: "start" });
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName)) e.focus({ preventScroll: true }); }, 120);
  const VIEW_NAME = { today: ["Open Today", "आज खोलें"], map: ["Open the live map", "लाइव मानचित्र खोलें"], analysis: ["Open Storm analysis", "तूफ़ान विश्लेषण खोलें"],
    learn: ["Open Learn", "सीखें खोलें"], about: ["Open About", "परिचय खोलें"] };
  const STAGE_NAME = { flow: ["Open the 3D view", "3D दृश्य खोलें"], map: ["Open the track map", "ट्रैक मानचित्र खोलें"], compare: ["Open Compare", "तुलना खोलें"],
    impact: ["Open Impact", "प्रभाव खोलें"], globe: ["Open the storm globe", "तूफ़ान ग्लोब खोलें"] };
  function action(spec) {
    if (!spec) return null; const [kind, arg = ""] = spec.split(/:(.*)/s), L = (pair) => pair[HI() ? 1 : 0];
    if (kind === "map") return [L(["Show it on the map", "मानचित्र पर दिखाएँ"]), () => { close(); location.hash = `#map?${arg}`; }];
    if (kind === "view") { const [v, st] = arg.split("/");
      return [L(st ? STAGE_NAME[st] || VIEW_NAME[v] : VIEW_NAME[v] || VIEW_NAME.today), () => { close(); S().show(v);
        if (st) setTimeout(() => { const b = document.querySelector(`button[role="tab"][data-stage="${st}"]`); if (b) b.click(); }, 150); }]; }
    if (kind === "learn") return [L(["Read the lesson", "पाठ पढ़ें"]), () => { close(); S().show("learn"); scrollTo(arg); }];
    if (kind === "about") return [L(["Open About", "परिचय खोलें"]), () => { close(); S().show("about"); scrollTo(arg); }];
    if (kind === "today") return [L(["Take me there", "वहाँ ले चलें"]), () => { close(); S().show("today"); scrollTo(arg); }];
    if (kind === "drawer") return [L(["Open it", "खोलें"]), () => { close(); const b = document.querySelector(`[data-open="${arg}"]`); if (b) b.click(); }];
    if (kind === "settings") return [L(["Open Settings", "सेटिंग खोलें"]), () => { close(); const b = $("#settings-btn"); if (b) b.click(); }];
    if (kind === "install") return [L(["Install the app", "ऐप इंस्टॉल करें"]), () => { close(); const b = $("#get-app"); if (b && !b.hidden) b.click(); else location.search = "?install"; }];
    if (kind === "tour") return [L(["Start the tour", "दौरा शुरू करें"]), () => tour()];
    return null;
  }
  for (const [id, grp, q, qhi, keys, en, hi, act] of KB.topics) {
    if (TOPICS.some((x) => x.id === id)) continue;
    TOPICS.push({ id, group: grp, q, qhi, keys: keys.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean),
      a: () => { const a = action(act); return { text: HI() ? hi : en, acts: a ? [a] : [] }; } });
  }
  for (const tp of TOPICS) {
    if (!tp.group) tp.group = GROUP_OF[tp.id] || (tp.id.startsWith("cur-") ? "map" : "sci");
    if (!tp.qhi && GH[tp.id]) tp.qhi = GH[tp.id];
    // older topics matched any substring: keep that by turning their single words into prefixes
    if (!tp.kb) { tp.kb = true; tp.keys = tp.keys.map((k) => { k = k.trim(); return !/[\s*]/.test(k) && /^[a-z]/.test(k) && k.length >= 4 && !KB.topics.some((x) => x[0] === tp.id) ? `${k}*` : k; }); }
  }
  const Q = (tp) => (HI() && tp.qhi) || tp.q;

  // ---------------------------------------------------------------- matching: phrases, whole words and word starts
  const STOP = new Set("a an the is are was were be am i me my we you your it its this that these those to of in on at for from by with and or not no do does did can could will would should shall may might what whats how why where when which who whom there here please tell show explain about mean means meaning get give want know see use using kya hai hain ka ki ke ko se me mein".split(" "));
  const norm = (q) => ` ${q.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{M}\p{N}*/.+-]+/gu, " ").replace(/\s+/g, " ").trim()} `;
  function scoreTopic(tp, n, toks) {
    let sc = 0;
    for (const k of tp.keys) {
      if (k.endsWith("*")) { const st = k.slice(0, -1); if (st.length >= 2 && toks.some((w) => w.startsWith(st))) sc += 2 + st.length / 3; continue; }
      if (/\s/.test(k) || /[^\x00-\x7f]/.test(k)) { if (n.includes(` ${k} `) || (/[^\x00-\x7f]/.test(k) && n.includes(k))) sc += 3 + k.length / 3; continue; }
      if (toks.includes(k)) sc += 2 + k.length / 3;
      else if (k.length >= 4 && toks.some((w) => w.startsWith(k) && w.length - k.length <= 3)) sc += 1.5 + k.length / 4;     // plurals and endings
      else if (toks.some((w) => w.length >= 5 && k.startsWith(w))) sc += 1;                                                // a word cut short
    }
    if (sc) { const qw = norm(Q(tp) + " " + tp.q).split(" "); for (const w of toks) if (w.length >= 4 && qw.includes(w)) sc += 0.5; }
    return sc;
  }
  function rank(q) {
    const n = norm(q), toks = n.trim().split(" ").filter((w) => w && !STOP.has(w));
    return TOPICS.map((tp) => [tp, scoreTopic(tp, n, toks)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
  }
  function answer(q) {
    const r = rank(q), best = r[0];
    if (best && best[1] >= 2.5) {
      const out = best[0].a(), seen = new Set([best[0].id]);
      const rel = r.slice(1).filter((x) => x[1] >= 2 && x[0].q).map((x) => x[0]).slice(0, 3);
      for (const tp of TOPICS) { if (rel.length >= 3) break; if (tp.group === best[0].group && tp.q && !seen.has(tp.id) && !rel.includes(tp)) rel.push(tp); }
      return Object.assign(out, { related: rel.filter((tp) => !seen.has(tp.id)) });
    }
    const near = r.filter((x) => x[0].q).map((x) => x[0]).slice(0, 4);
    return { text: HI() ? (near.length ? "मुझे ठीक से समझ नहीं आया। क्या आप इनमें से कुछ पूछना चाहते हैं?" : "यह मुझे अभी नहीं पता। नीचे सभी विषय देखें, या आसान शब्दों में फिर पूछें।")
                        : (near.length ? "I'm not sure I understood. Did you mean one of these?" : "I don't know that one yet. Browse all the topics below, or try asking in other words."),
      acts: [], related: near, browse: true };
  }

  // ---------------------------------------------------------------- the guide panel
  const panel = $("#guide"), log = $("#g-log"), fab = $("#guide-fab");
  function say(who, text, acts = [], extra = {}) {
    const m = el("div", { class: `g-msg ${who}` }, [el("p", { text })]);
    if (acts.length) { const row = el("div", { class: "g-acts" }); for (const [label, fn] of acts) { const b = el("button", { type: "button", class: "btn ghost", text: label }); b.addEventListener("click", fn); row.append(b); } m.append(row); }
    if ((extra.related || []).length || extra.browse) {
      const row = el("div", { class: "g-rel" });
      if ((extra.related || []).length) row.append(el("span", { class: "g-rel-h", text: extra.browse ? "" : (HI() ? "संबंधित:" : "Related:") }));
      for (const tp of extra.related || []) { const b = el("button", { type: "button", class: "chip-l", text: Q(tp) }); b.addEventListener("click", () => pick(tp)); row.append(b); }
      if (extra.browse) { const b = el("button", { type: "button", class: "chip-l g-browse-btn", text: HI() ? "सभी विषय देखें" : "Browse all topics" }); b.addEventListener("click", browse); row.append(b); }
      m.append(row);
    }
    log.append(m); log.scrollTop = log.scrollHeight; return m;
  }
  function reply(r) { setTimeout(() => say("bot", r.text, r.acts, { related: r.related, browse: r.browse }), 180); }
  function pick(tp) { say("me", Q(tp)); const r = tp.a(); const rel = TOPICS.filter((x) => x.group === tp.group && x.q && x.id !== tp.id).slice(0, 3); reply(Object.assign(r, { related: r.related || rel })); }
  function browse() {
    const m = el("div", { class: "g-msg bot g-browse" }, [el("p", { text: HI() ? "मैं इन सब के बारे में बता सकता हूँ। कोई विषय चुनें:" : "Here is everything I can help with. Pick a topic:" })]);
    for (const [g, names] of Object.entries(GROUPS)) {
      const list = TOPICS.filter((tp) => tp.group === g && tp.q); if (!list.length) continue;
      const d = el("details", {}, [el("summary", { text: `${names[HI() ? 1 : 0]} (${list.length})` })]), row = el("div", { class: "g-rel" });
      for (const tp of list) { const b = el("button", { type: "button", class: "chip-l", text: Q(tp) }); b.addEventListener("click", () => pick(tp)); row.append(b); }
      d.append(row); m.append(d);
    }
    log.append(m); m.querySelector("details").open = true; log.scrollTop = log.scrollHeight;
  }
  function suggestions() {
    const box = $("#g-sugg"); box.textContent = "";
    for (const id of ["now", "town", "install", "s3d", "record", "form", "layers", "ready"]) {
      const tp = TOPICS.find((x) => x.id === id); if (!tp) continue; const b = el("button", { type: "button", class: "chip-l", text: Q(tp) });
      b.addEventListener("click", () => pick(tp)); box.append(b);
    }
    const b = el("button", { type: "button", class: "chip-l g-browse-btn", text: HI() ? "सभी विषय" : "All topics" }); b.addEventListener("click", browse); box.append(b);
  }
  function ask(q) { say("me", q); reply(answer(q)); }
  function open() {
    panel.hidden = false; fab.setAttribute("aria-expanded", "true");
    if (!log.childElementCount) { say("bot", HI() ? "नमस्ते! मैं आपको साइट दिखा सकता हूँ और जो दिखता है उसे समझा सकता हूँ। कोई सवाल पूछें या नीचे से चुनें।" : "Hello! I can show you around and explain what you see. Ask a question or pick one below."); suggestions(); }
    $("#g-q").focus();
  }
  const close = () => { panel.hidden = true; fab.setAttribute("aria-expanded", "false"); };
  fab.addEventListener("click", () => (panel.hidden ? open() : close()));
  $("#guide-x").addEventListener("click", close);
  $("#g-ask").addEventListener("submit", (e) => { e.preventDefault(); const q = $("#g-q").value.trim(); if (q) { ask(q); $("#g-q").value = ""; } });

  // ---------------------------------------------------------------- guided tour
  const STEPS = [
    ["today", "#t-headline", "Today", "The headline tells you, in plain words, which cyclones are active and where."],
    ["today", ".place", "Your town", "Choose your town to see whether a storm may come near in the next five days, plus a five-day rain, wind and sea forecast."],
    ["today", "#t-storms", "Storms right now", "Each active storm with its strength in km/h and where it is heading. Open it on the map or in the analysis."],
    ["map", ".viewseg", "3D globe or flat map", "Switch between a 3D globe and a flat map. In 3D you can stack all heights to see a cyclone's vortex."],
    ["map", ".layers", "Layers", "Choose what the moving lines show (wind, waves or currents), what colours the map, and the teaching overlays."],
    ["map", ".timebar", "Time", "Slide from two days ago to five days ahead, or press play."],
    ["map", ".level", "Height", "Move up through the atmosphere, from the surface to about 12 km."],
    ["analysis", ".stage-tabs", "Storm analysis", "For each storm: 3D flow, track map, comparison and impact, all on one shared timeline."],
    ["learn", "#l-game", "Learn by playing", "Try the ingredients game: can you make a cyclone form?"],
    ["about", "#about-h", "About", "Where the data come from, how the estimates are made, and how to cite the site."],
    ["today", "#guide-fab", "Ask the guide", "Ask me anything, any time. That's the tour!"],
  ];
  const STEPS_HI = [["आज", "मुख्य पंक्ति सरल शब्दों में बताती है कि कौन से चक्रवात सक्रिय हैं और कहाँ।"], ["आपका शहर", "अपना शहर चुनें और देखें कि अगले पाँच दिनों में कोई तूफ़ान पास आ सकता है या नहीं, साथ में बारिश, हवा और समुद्र का पाँच दिन का पूर्वानुमान।"],
    ["अभी के तूफ़ान", "हर सक्रिय तूफ़ान, उसकी ताकत किमी/घंटा में और उसकी दिशा। उसे मानचित्र या विश्लेषण में खोलें।"], ["3D ग्लोब या सपाट मानचित्र", "3D ग्लोब और सपाट मानचित्र के बीच बदलें। 3D में सभी ऊँचाइयाँ एक साथ देखकर चक्रवात का भँवर देखें।"],
    ["परतें", "चुनें कि चलती रेखाएँ क्या दिखाएँ (हवा, लहरें या धाराएँ), मानचित्र का रंग किससे हो, और शिक्षण परतें।"], ["समय", "दो दिन पहले से पाँच दिन आगे तक खिसकाएँ, या चलाएँ दबाएँ।"], ["ऊँचाई", "सतह से लगभग 12 किमी तक वायुमंडल में ऊपर जाएँ।"],
    ["तूफ़ान विश्लेषण", "हर तूफ़ान के लिए: 3D प्रवाह, ट्रैक मानचित्र, तुलना और प्रभाव, एक ही समयरेखा पर।"], ["खेलकर सीखें", "सामग्री वाला खेल आज़माएँ: क्या आप चक्रवात बना सकते हैं?"],
    ["परिचय", "डेटा कहाँ से आता है, अनुमान कैसे बनते हैं, और साइट को कैसे उद्धृत करें।"], ["गाइड से पूछें", "कभी भी कुछ भी पूछें। दौरा पूरा हुआ!"]];
  let step = 0;
  function tour() { close(); step = 0; $("#tour").hidden = false; showStep(); }
  function showStep() {
    const [view, sel, title, text] = STEPS[step]; if (S().show && document.body.dataset.view !== view) S().show(view);
    setTimeout(async () => {
      if (view === "map" && S().initMap) await S().initMap();
      const target = $(sel), spot = $("#tour-spot"), tip = $("#tour-tip");
      if (target) target.scrollIntoView({ block: "center" });
      const r = target ? target.getBoundingClientRect() : { left: innerWidth / 2 - 100, top: innerHeight / 2 - 40, width: 200, height: 80 };
      Object.assign(spot.style, { left: `${r.left - 8}px`, top: `${r.top - 8}px`, width: `${r.width + 16}px`, height: `${r.height + 16}px` });
      tip.textContent = "";
      const hi = HI() && STEPS_HI[step], tTitle = hi ? hi[0] : title, tText = hi ? hi[1] : text;
      tip.append(el("p", { class: "tt-step", text: HI() ? `${STEPS.length} में से ${step + 1}` : `${step + 1} of ${STEPS.length}` }), el("h3", { text: tTitle }), el("p", { text: tText }));
      const row = el("div", { class: "g-acts" });
      if (step > 0) { const b = el("button", { type: "button", class: "btn ghost", text: HI() ? "पीछे" : "Back" }); b.addEventListener("click", () => { step--; showStep(); }); row.append(b); }
      const n = el("button", { type: "button", class: "btn", text: step < STEPS.length - 1 ? (HI() ? "आगे" : "Next") : (HI() ? "पूरा करें" : "Finish") }); n.addEventListener("click", () => { if (step < STEPS.length - 1) { step++; showStep(); } else endTour(); }); row.append(n);
      const x = el("button", { type: "button", class: "btn ghost", text: HI() ? "छोड़ें" : "Skip" }); x.addEventListener("click", endTour); row.append(x);
      tip.append(row);
      const below = r.top + r.height + 220 < innerHeight;
      Object.assign(tip.style, { left: `${Math.max(12, Math.min(innerWidth - 352, r.left))}px`, top: below ? `${r.top + r.height + 16}px` : `${Math.max(12, r.top - 200)}px` });
      n.focus();
    }, view === "map" ? 400 : 150);
  }
  function endTour() { $("#tour").hidden = true; try { localStorage.setItem("tc-toured", "1"); } catch (e) { /* ignore */ } }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#tour").hidden) endTour(); });

  // ---------------------------------------------------------------- quick quizzes (Learn)
  const QUIZ = {
    cells: [["Where does air rise in the Hadley cell?", ["Near the equator", "Around 30° latitude", "Over the poles"], 0, "Warm air rises near the equator, in the ITCZ, and sinks around 30°."],
            ["Which winds blow at the surface between 30° and 60°?", ["Trade winds", "Westerlies", "Polar easterlies"], 1, "The Ferrel cell gives the westerlies, which carry weather from west to east."]],
    walker: [["During El Niño, where does the rising branch of the Walker circulation move?", ["West, towards Africa", "East, towards the central Pacific", "It disappears for good"], 1, "Warm water spreads east, and the rising air follows it."],
             ["Which region's sea temperature defines El Niño?", ["The Bay of Bengal", "Niño 3.4 in the equatorial Pacific", "The North Atlantic"], 1, "Niño 3.4 is 5°S–5°N, 170°W–120°W."]],
    tc: [["About how warm must the sea be for a tropical cyclone?", ["About 15 °C", "About 26.5 °C", "About 35 °C"], 1, "Below about 26.5 °C the sea does not give enough heat and moisture."],
         ["Why do cyclones almost never form on the equator?", ["The sea is too cold", "The Earth's spin cannot start the swirl there", "There is no wind"], 1, "The Coriolis effect, which turns the winds into a spin, is zero at the equator."]],
    surge: [["Why is storm surge worst at the head of the Bay of Bengal?", ["The water there is warmest", "The shelf is wide and shallow, so wind-driven water piles up", "Cyclones there are always the strongest"], 1, "Over a shallow shelf the water pushed by the wind has nowhere to go but up and inland."],
             ["Which storm usually brings the most rain to one place?", ["A fast-moving strong storm", "A slow-moving storm, even a weak one", "A storm far out at sea"], 1, "Rain adds up with time: a storm that lingers keeps its rainbands over the same place."]],
  };
  const QUIZ_HI = {
    cells: [["हैडली कोशिका में हवा कहाँ ऊपर उठती है?", ["भूमध्य रेखा के पास", "लगभग 30° अक्षांश पर", "ध्रुवों पर"], 0, "गर्म हवा भूमध्य रेखा के पास, ITCZ में, ऊपर उठती है और लगभग 30° पर नीचे उतरती है।"],
            ["30° और 60° के बीच सतह पर कौन सी हवाएँ चलती हैं?", ["व्यापारिक पवनें", "पछुआ हवाएँ", "ध्रुवीय पुरवा हवाएँ"], 1, "फ़ेरल कोशिका पछुआ हवाएँ देती है, जो मौसम को पश्चिम से पूर्व की ओर ले जाती हैं।"]],
    walker: [["एल नीनो के दौरान वॉकर परिसंचरण की ऊपर उठने वाली शाखा कहाँ जाती है?", ["पश्चिम में, अफ़्रीका की ओर", "पूर्व में, मध्य प्रशांत की ओर", "हमेशा के लिए गायब हो जाती है"], 1, "गर्म पानी पूर्व की ओर फैलता है, और ऊपर उठती हवा उसके साथ जाती है।"],
             ["किस क्षेत्र का समुद्री तापमान एल नीनो तय करता है?", ["बंगाल की खाड़ी", "भूमध्यरेखीय प्रशांत में नीनो 3.4", "उत्तरी अटलांटिक"], 1, "नीनो 3.4 क्षेत्र 5°S–5°N, 170°W–120°W है।"]],
    tc: [["उष्णकटिबंधीय चक्रवात के लिए समुद्र लगभग कितना गर्म होना चाहिए?", ["लगभग 15 °C", "लगभग 26.5 °C", "लगभग 35 °C"], 1, "लगभग 26.5 °C से नीचे समुद्र पर्याप्त गर्मी और नमी नहीं देता।"],
         ["चक्रवात लगभग कभी भूमध्य रेखा पर क्यों नहीं बनते?", ["समुद्र बहुत ठंडा है", "पृथ्वी का घूमना वहाँ भँवर शुरू नहीं कर पाता", "वहाँ हवा नहीं होती"], 1, "कोरिओलिस प्रभाव, जो हवाओं को घुमाता है, भूमध्य रेखा पर शून्य होता है।"]],
    surge: [["बंगाल की खाड़ी के उत्तरी छोर पर तूफ़ानी लहरें सबसे ख़तरनाक क्यों होती हैं?", ["वहाँ पानी सबसे गर्म है", "समुद्र तल चौड़ा और उथला है, इसलिए हवा से धकेला पानी ऊपर चढ़ता है", "वहाँ चक्रवात हमेशा सबसे शक्तिशाली होते हैं"], 1, "उथले समुद्र तल पर हवा से धकेले पानी के पास ऊपर और अंदर की ओर जाने के सिवा कोई रास्ता नहीं होता।"],
             ["किसी एक जगह आमतौर पर सबसे ज़्यादा बारिश कौन सा तूफ़ान लाता है?", ["तेज़ चलने वाला शक्तिशाली तूफ़ान", "धीमा चलने वाला तूफ़ान, चाहे कमज़ोर हो", "समुद्र में दूर का तूफ़ान"], 1, "बारिश समय के साथ जुड़ती है: रुकने वाला तूफ़ान अपनी बारिश की पट्टियाँ उसी जगह पर रखता है।"]],
  };
  function buildQuizzes() { for (const box of $$(".quiz[data-quiz]")) {
    const qs = (HI() ? QUIZ_HI : QUIZ)[box.dataset.quiz]; if (!qs) continue; box.hidden = false; box.textContent = "";
    box.append(el("h3", { text: HI() ? "छोटी क्विज़" : "Quick quiz" }));
    qs.forEach(([q, opts, ok, why]) => {
      const f = el("div", { class: "qz" }, [el("p", { class: "qz-q", text: q })]), fb = el("p", { class: "qz-fb", "aria-live": "polite" });
      opts.forEach((o, i) => { const b = el("button", { type: "button", class: "qz-o", text: o });
        b.addEventListener("click", () => { for (const x of $$(".qz-o", f)) x.disabled = true; b.classList.add(i === ok ? "right" : "wrong"); $$(".qz-o", f)[ok].classList.add("right");
          fb.textContent = `${i === ok ? (HI() ? "सही! " : "Right! ") : (HI() ? "पूरी तरह नहीं। " : "Not quite. ")}${why}`; }); f.append(b); });
      f.append(fb); box.append(f);
    });
  } }
  buildQuizzes();

  // ---------------------------------------------------------------- the ingredients game
  const g = { sst: $("#g-sst"), rh: $("#g-rh"), sh: $("#g-sh"), lat: $("#g-lat") };
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  function game() {
    if (!g.sst) return;
    const sst = +g.sst.value, rh = +g.rh.value, sh = +g.sh.value, lat = +g.lat.value;
    $("#g-sst-o").textContent = `${sst} °C`; $("#g-rh-o").textContent = `${rh}%`; $("#g-sh-o").textContent = `${sh} m/s`; $("#g-lat-o").textContent = `${lat}°`;
    const f1 = clamp((sst - 25.5) / 3), f2 = clamp((rh - 40) / 35), f3 = clamp((25 - sh) / 15), f4 = lat < 5 ? lat / 5 * 0.5 : lat > 25 ? clamp((35 - lat) / 10) : 1;
    const pot = f1 * f2 * f3 * f4;
    $("#g-verdict").textContent = pot >= 0.6 ? T("gm.yes", "Yes: a strong cyclone could form and keep growing.") : pot >= 0.3 ? T("gm.maybe", "Maybe: a weak storm could form, but it may struggle.") : T("gm.no", "Unlikely: a cyclone would not form or would fall apart.");
    $("#g-verdict").className = `g-verdict ${pot >= 0.6 ? "go" : pot >= 0.3 ? "maybe" : "no"}`;
    const why = $("#g-why"); why.textContent = "";
    const item = (good, t) => why.append(el("li", { class: good ? "ok" : "no", text: `${good ? "✓" : "✗"} ${t}` }));
    item(sst >= 26.5, sst >= 26.5 ? T("gm.sst1", "The sea is warm enough to fuel a storm.") : T("gm.sst0", "The sea is too cool: below about 26.5 °C there is not enough heat and moisture."));
    item(rh >= 60, rh >= 60 ? T("gm.rh1", "The air is moist enough.") : T("gm.rh0", "Dry air would be pulled in and choke the thunderstorms."));
    item(sh <= 12, sh <= 12 ? T("gm.sh1", "Shear is weak, so the storm can stay upright.") : T("gm.sh0", "Strong shear tilts the storm and blows its top away."));
    item(lat >= 5 && lat <= 25, lat < 5 ? T("gm.lat0", "Too close to the equator: the Earth's spin cannot start the swirl.") : lat > 25 ? T("gm.lat2", "Far from the tropics, the sea usually gets too cool.") : T("gm.lat1", "Far enough from the equator for the Earth's spin to start a swirl."));
    // the storm picture: bigger and rounder when conditions are good, tilted by shear
    const svg = $("#g-art"), R = 25 + 70 * pot, tilt = Math.min(60, sh * 1.5), arms = pot > 0.15 ? 3 : 0;
    let h = `<rect x="0" y="180" width="300" height="40" fill="${sst >= 26.5 ? "#2f8fc4" : "#7fa6bf"}" opacity=".6"/>`;
    if (arms) { h += `<g class="g-spin" style="transform-origin:${150 + tilt / 2}px 100px">`;
      for (let k = 0; k < arms; k++) { const a = k * 120; h += `<path d="M${150 + tilt / 2},100 q${R * .6},${-R * .2} ${R},${R * .35}" transform="rotate(${a} ${150 + tilt / 2} 100)" fill="none" stroke="#e8f0f4" stroke-width="${4 + 14 * pot}" stroke-linecap="round" opacity="${.35 + .6 * pot}"/>`; }
      h += `<circle cx="${150 + tilt / 2}" cy="100" r="${pot > 0.6 ? 7 : 3}" fill="${pot > 0.6 ? "#0b2a3c" : "#e8f0f4"}"/></g>`; }
    else h += `<g fill="#c9d6de" opacity=".8"><ellipse cx="120" cy="90" rx="26" ry="12"/><ellipse cx="185" cy="120" rx="20" ry="9"/></g>`;
    svg.innerHTML = h;
  }
  if (g.sst) { for (const i of Object.values(g)) i.addEventListener("input", game);
    const P = { bob: [29.5, 75, 6, 14], arab: [28.5, 70, 30, 15], eq: [29, 80, 5, 1], cold: [24, 60, 8, 20] };
    $$("[data-preset]").forEach((b) => b.addEventListener("click", () => { const v = P[b.dataset.preset]; [g.sst.value, g.rh.value, g.sh.value, g.lat.value] = v; game(); }));
    game(); }

  document.addEventListener("langchange", () => { buildQuizzes(); game(); if (log.childElementCount) { log.textContent = ""; } if (!panel.hidden) open(); });
  window.TCGuide = { open, tour, ask };
})();
