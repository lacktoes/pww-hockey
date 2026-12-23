/* PWW Wrapped. Reads docs/wrapped.json (which edition is newest) and that edition's file;
 * scripts/wrapped.py works out every number and picks every line. #<team number> opens a team. */
(function () {
  "use strict";
  const app = document.getElementById("app");
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ord = n => n + (n % 100 >= 10 && n % 100 <= 20 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"));
  const pct = p => p >= 0.995 ? ">99%" : p <= 0.005 ? "<1%" : Math.round(p * 100) + "%";
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private window */ } } };
  let W, team, deck = [], at = 0;
  let guessed = {};

  // ── Pieces ──
  const h2 = s => `<h2 class="${String(s).length > 17 ? "long" : ""}">${esc(s)}</h2>`;
  const roast = c => `<p class="roast">${esc(c.roast)}</p>`;
  const mug = p => `<div class="spot"><img src="${esc(p.img)}" alt="" onerror="this.remove()"></div>`;
  const stats = l => `<div class="stats">${l.map(([n, w]) => `<div><b>${esc(n)}</b>${esc(w)}</div>`).join("")}</div>`;
  const call = c => c.min == null ? "" : c.min
    ? `<div class="call"><div>${esc(c.call)}</div><b>${c.min} min</b></div>`
    : `<div class="call none"><div>No penalty. This time.</div></div>`;
  const logo = t => esc(W.teams[t].logo);
  const rec = (r, words = true) => `${r[0]}-${r[1]}-${r[2]}`;
  const card = (cls, html) => `<section class="card ${cls}" aria-live="polite">${html}</section>`;
  const player = (cls, kick, c, sub) => card(cls, `<p class="kick">${kick}</p>${h2(c.name)}<p class="sub">${sub}</p>${mug(c)}${stats(c.line)}${roast(c)}${call(c)}`);
  const points = c => ({ ...c, line: [[c.pts.toLocaleString("en-AU"), "points"], ...c.line.slice(0, 2)] });
  const times = n => n === 1 ? "once" : n === 2 ? "twice" : n + " times";
  // A league table: rows of {img, name, sub, right, fill (0-1), me}
  const board = (rows, cls = "") => `<ol class="board ${cls}">${rows.map((x, i) => `<li class="${x.me ? "me" : ""}" style="--w:${Math.round((x.fill || 0) * 100)}%"><i>${x.no || i + 1}</i><img src="${esc(x.img)}" alt="" onerror="this.style.visibility='hidden'"><span>${esc(x.name)}<small>${esc(x.sub)}</small></span><b>${esc(x.right)}</b></li>`).join("")}</ol>`;
  const label = () => W.edition === "full" ? "Season Wrapped" : "Half-Season Wrapped";

  // ── Cards ──
  const CARDS = {
    cover: () => card("ink cover", `<div class="stripes"></div><img class="crest" src="${logo(team)}" alt=""><p class="kick">${label()}</p>${h2(team)}
      <p class="sub">${W.through} weeks of evidence. One referee. He's seen the tape and he's not happy.</p><button class="go" data-next>Face the music</button>`),

    record: c => card("ice", `<p class="kick">${W.edition === "full" ? "Where you finished" : "Where you stand"}</p><div class="big">${ord(c.rank)}</div>
      ${stats([[rec(c.cats), "categories"], [rec(c.matchups), "matchups"]])}
      <p class="sub">${c.all_play === c.rank ? `If everyone had played everyone every week, you'd still be ${ord(c.all_play)}. No excuses.`
        : c.all_play < c.rank ? `If everyone had played everyone every week, you'd be ${ord(c.all_play)}. The schedule has not been kind.`
        : `If everyone had played everyone every week, you'd be ${ord(c.all_play)}. Thank the schedule.`}</p>
      <div class="ranks">${c.ranks.map(([k, v]) => `<div><span>${k}</span><i><u style="width:${Math.round((13 - v) / 12 * 100)}%"></u></i><b>${ord(v)}</b></div>`).join("")}</div>${roast(c)}`),

    weekly: c => {
      const top = Math.max(...c.weeks.map(x => x[1] || 0));
      const way = { up: "Heading up", down: "Heading down", flat: c.now <= 5 ? "Annoyingly steady" : "Going nowhere" }[c.way];
      return card("ink", `<p class="kick">Your weekly results</p>${h2(way)}
        <p class="sub">Average weekly finish: ${c.now} over the last ${c.span} weeks, ${c.before} before that.</p>
        <div class="weeks ${c.weeks.length > 14 ? "many" : ""}">${c.weeks.map(([w, x, p, res]) => `<div class="${res || "none"}"><b class="${p === 1 ? "first" : ""}">${p || "–"}</b><i style="height:${Math.round((x || 0) / top * 100)}%"></i><small>${w}</small></div>`).join("")}</div>
        <p class="key"><span class="W"></span>won your matchup <span class="L"></span>lost it. The number is where your score finished that week.</p>
        ${stats([[c.firsts, c.firsts === 1 ? "week won" : "weeks won"], [c.podiums, "top 3s"], [c.lasts, "dead last"]])}${roast(c)}`);
    },

    mvp: c => card("blue", `<p class="kick">Your MVP</p>${h2(c.name)}<p class="sub">${c.line.map(x => x.join(" ")).join(", ")} in ${c.gp} games for you</p>${mug(c)}
      ${stats([[c.pts.toLocaleString("en-AU"), "points"], [c.per, "a game"], [c.best[0], "best, week " + c.best[1]]])}<p class="note">Points are a player's share of your weekly scores.</p>${roast(c)}`),

    mvps: c => card("ink", `<p class="kick">Every team's MVP</p>${h2(c.rank === 1 ? "Yours is the best" : c.rank === 12 ? "Yours is the worst" : `Yours ranks ${ord(c.rank)}`)}
      ${board(c.table.map(x => ({ img: x.img, name: x.name, sub: x.team, right: x.pts.toLocaleString("en-AU"), fill: x.pts / c.table[0].pts, me: x.team === team })))}${roast(c)}`),

    stars: c => card("blue", `<p class="kick">Your best skater, every week</p>${h2(`${c.lead.split(" ").slice(1).join(" ")} led you ${times(c.times)}`)}
      <div class="stars ${c.rows.length > 16 ? "many" : ""}">${c.rows.map(x => `<div class="${x.res || ""}"><img src="${esc(x.img)}" alt="${esc(x.name)}" title="${esc(x.name)}"><b class="${x.pts === c.top ? "first" : ""}">${x.pts}</b><small>${x.week} ${esc(x.name.split(" ").slice(1).join(" "))}</small></div>`).join("")}</div>
      <p class="key">Week, name and points. White ring, you won. Red ring, you wasted it.</p>${roast(c)}`),

    core: c => card("ice", `<p class="kick">Who's doing the work</p>${h2(`Five skaters, ${c.five}% of your points`)}
      <div class="share">${c.top.map(x => `<i style="width:${x.share}%"></i>`).join("")}<i class="g" style="width:${c.goalies}%"></i></div>
      ${board([...c.top.map(x => ({ img: x.img, name: x.name, sub: x.pts.toLocaleString("en-AU") + " points", right: Math.round(x.share) + "%" })),
        ...(c.goalie ? [{ no: "G", img: c.goalie.img, name: "Goalies", sub: "mostly " + c.goalie.name, right: c.goalies + "%" }] : []),
        { no: "+", img: logo(team), name: "Everyone else", sub: `${c.skaters - c.top.length} other skaters`, right: Math.max(0, 100 - c.five - c.goalies) + "%" }], "light")}${roast(c)}`),

    draft: c => card("blue", `<p class="kick">Draft class, ${ord(c.rank)} of 12</p>${h2("Draft grade: " + c.grade)}
      ${board(c.table.map(([t, g]) => ({ img: logo(t), name: t, sub: "", right: g, fill: 0, me: t === team })), "slim")}
      <p class="key">What everyone you drafted has done, for anyone, against what picks like yours usually bring.</p>${roast(c)}`),

    highs: c => card("ice", `<p class="kick">Biggest weeks in the league</p>${h2(c.mine ? (c.mine === 1 ? "One of these is yours" : `${c.mine} of these are yours`) : "None of these are yours")}
      ${board(c.top.map(([x, t, w]) => ({ img: logo(t), name: t, sub: "Week " + w, right: x, fill: x / c.top[0][0], me: t === team })), "light")}
      <p class="label">And the worst week anyone's had</p>
      ${board([{ no: "!", img: logo(c.low[1]), name: c.low[1], sub: "Week " + c.low[2], right: c.low[0], fill: c.low[0] / c.top[0][0], me: c.low[1] === team }], "light")}
      ${c.mine ? "" : `<p class="sub">Your best: ${c.my_best[0]} in week ${c.my_best[1]}.</p>`}${roast(c)}`),

    yearbook: c => card("ink", `<p class="kick">The league yearbook</p>${h2("Look at the state of you all")}
      <div class="book">${c.rows.map(([t, n, x]) => `<div class="${t === team ? "me" : ""}"><img src="${logo(t)}" alt=""><b>${esc(n.replace(/^The /, ""))}</b><small>${esc(x)}</small><small class="who">${esc(t)}</small></div>`).join("")}</div>`),

    dud: c => {
      if (guessed.dud) {
        const right = guessed.dud === c.id;
        return card("red", `<p class="kick">${guessed.dud === "skip" ? "Your dud" : right ? "Correct. You knew, and you kept starting him." : "Wrong. It gets worse."}</p>${h2(c.name)}<p class="sub">${c.line.map(x => x.join(" ")).join(", ")}</p>${mug(c)}
          ${stats([[c.per, "points a start"], [c.team_per, "your skaters' average"], [c.gp, "starts"]])}${c.also.length ? `<p class="note">Also guilty: ${c.also.map(([n, v]) => `${esc(n)} (${v})`).join(", ")}</p>` : ""}${roast(c)}${call(c)}`);
      }
      const opts = [c, ...c.suspects].sort((a, b) => a.name.localeCompare(b.name));
      return card("red", `<p class="kick">One of these is your dud</p>${h2("Name the culprit")}<p class="sub">The least useful player you kept starting. All three have been regulars for you.</p>
        <div class="guess">${opts.map(o => `<button data-guess="dud" data-v="${esc(o.id)}"><img src="${esc(o.img)}" alt="" onerror="this.remove()">${esc(o.name)}</button>`).join("")}</div>`);
    },

    steal: c => player("ice", "Draft steal", c, `Pick ${c.pick}, round ${c.round}. Yahoo ranks him <b>${c.yrank ? ord(c.yrank) : "outside the top " + c.cap}</b>.${c.kept ? "" : " Not on your team anymore, naturally."}`),
    bust: c => player("ink", "Draft fail", c, `Pick ${c.pick}, round ${c.round}. Yahoo ranks him <b>${c.yrank ? ord(c.yrank) : "outside the top " + c.cap}</b>.${c.hurt ? ` Only ${c.gp} games, so blame the injury if you must.` : c.kept ? "" : " Already gone from your team."}`),
    pickup: c => player("blue", "Best pickup", points(c), `Added ${esc(c.date)}, one of your ${c.adds} pickups.${c.kept ? "" : " Then you let him go."}`),
    gone: c => player("red", "The one that got away", points(c), `Dropped ${esc(c.date)}. ${c.back ? `This is before you crawled back for him on ${esc(c.back)}.` : c.now ? `Since then. ${c.now === team ? "You have him back now." : "Now with " + esc(c.now) + "."}` : "Since then, and he's free to a good home."}`),

    trade: c => {
      const side = ps => `<div class="rows compact">${ps.slice(0, 3).map(p => `<div class="row"><img class="mug" src="${esc(p.img)}" alt="" onerror="this.remove()"><div><strong>${esc(p.name)}</strong>${p.line.length ? p.line.map(x => x.join(" ")).join(", ") + " since" : "hasn't played since"}</div></div>`).join("")}${ps.length > 3 ? `<p class="sub">and ${ps.length - 3} more</p>` : ""}</div>`;
      return card("ice", `<p class="kick">Trade court</p>${h2(c.won > 0 ? "You fleeced them" : c.won < 0 ? "You got fleeced" : "Nobody won")}<p class="sub">With ${esc(c.with)}, ${esc(c.date)}</p>
        <p class="label">You got</p>${side(c.got)}<p class="label">You gave</p>${side(c.gave)}${roast(c)}${call(c)}`);
    },

    goalies: c => card("blue", `<p class="kick">Weeks short of ${c.min} goalie games</p><div class="big">${c.weeks.length}</div>
      <p class="sub">Week${c.weeks.length > 1 ? "s" : ""} ${c.weeks.join(", ")}. Fall short and you forfeit wins, saves, save percentage and shutouts.${c.cost ? ` ${c.cost} of those categories you'd otherwise have won or tied.` : " You'd have lost them all anyway."}</p>${roast(c)}${call(c)}`),

    beat: c => card("ice", `<p class="kick">${c.pww_rank > 5 ? "The closest you came to an excuse" : "Worst beat"}, week ${c.week}</p>${h2("Lost to " + c.opp)}
      <div class="versus"><span><b>${c.score[0]}</b>${ord(c.pww_rank)} best week in the league</span><i>${c.score[2] ? c.score[2] + " tied" : "to"}</i><span><b>${c.score[1]}</b>${ord(c.opp_rank)} best week in the league</span></div>
      ${c.close.length ? `<p class="label">The categories that got away</p><div class="stats">${c.close.map(([l, x, y]) => `<div><b>${x}–${y}</b>${({ G: "goals", A: "assists", PIM: "penalty mins", PPP: "power play", SOG: "shots", FW: "faceoffs", HIT: "hits", BLK: "blocks", W: "goalie wins", SV: "saves", SHO: "shutouts" })[l] || l}</div>`).join("")}</div>` : ""}<p class="sub">In matchups decided by one category, you're ${c.by_one[0]}-${c.by_one[1]}.</p>${roast(c)}`),

    rival: c => {
      if (!guessed.rival) {
        const o = [c.nemesis, ...c.others].sort((a, b) => a.localeCompare(b));
        return card("red", `<p class="kick">Somebody in this league owns you</p>${h2("Who is it?")}<p class="sub">Your worst record against anyone, over this season and last.</p>
          <div class="guess">${o.map(t => `<button data-guess="rival" data-v="${esc(t)}"><img class="logo" src="${logo(t)}" alt="">${esc(t)}</button>`).join("")}</div>`);
      }
      const r = (t, x, w) => `<p class="label">${w}</p><div class="rows"><div class="row"><img src="${logo(t)}" alt=""><div><strong>${esc(t)}</strong>${x[3]}-${x[4]}-${x[5]} in categories</div><b>${rec(x)}</b></div></div>`;
      return card("red", `<p class="kick">${guessed.rival === "skip" ? "This season and last" : guessed.rival === c.nemesis ? "Correct. The scars help." : "Wrong. You've blocked it out."}</p>${h2("Owned by " + c.nemesis)}
        ${r(c.nemesis, c.n_rec, "Your nemesis")}${r(c.victim, c.v_rec, "Your favourite victim")}
        <p class="label">Everyone, from owned to owner</p><div class="all">${c.all.map(([t, x]) => `<div class="${x[0] > x[1] ? "W" : x[0] < x[1] ? "L" : "T"}"><img src="${logo(t)}" alt="${esc(t)}" title="${esc(t)}">${x[0]}-${x[1]}${x[2] ? "-" + x[2] : ""}</div>`).join("")}</div>${roast(c)}`);
    },

    type: c => card("blue", `<p class="kick">Your manager type</p>${h2(c.name)}<div class="spot"><img src="${logo(team)}" alt="" style="height:62%;border-radius:50%;margin-bottom:12%"></div>${roast(c)}`),

    odds: c => card("ink", `<p class="kick">Your chance of making the playoffs</p><div class="big">${pct(c.playoffs)}</div><div class="odds"><i style="width:${Math.max(1, c.playoffs * 100)}%"></i></div>
      <p class="sub">From playing out the rest of the season 20,000 times. Top six go through. After week ${W.through}.</p>${roast(c)}`),

    sheet: c => card("red", `<p class="kick">${esc(team)}</p>${h2("Your penalty sheet")}
      <div class="sheet"><ul>${c.rows.map(([n, d, m]) => `<li><span>${esc(n)}<small>${esc(d)}</small></span><b>${m || "–"}</b></li>`).join("")}</ul>
      <div class="tot"><span>${c.rank === 1 ? "Dirtiest team in the league" : c.rank === 12 ? "Cleanest team in the league" : ord(c.rank) + " most in the league"}</span><b>${c.total} min</b></div></div>
      ${roast(c)}<div class="acts"><button data-share>Share this</button><button data-pick>Another team</button></div>`),
  };
  const ORDER = ["cover", "record", "weekly", "mvp", "mvps", "stars", "core", "dud", "steal", "bust", "draft", "pickup", "gone", "trade", "goalies", "beat", "highs", "rival", "type", "yearbook", "odds", "sheet"];

  // ── Moving around ──
  function draw() {
    const k = deck[at], c = W.teams[team].cards[k] || {};
    app.innerHTML = `<div class="stage">${CARDS[k](c)}<div class="bars">${deck.map((_, i) => `<i class="${i <= at ? "on" : ""}"></i>`).join("")}</div>
      <div class="top"><span></span><button data-pick>Close</button></div>
      <button class="arrow prev" data-prev>Previous</button><button class="arrow next" data-next>Next</button></div>`;
    const cls = app.querySelector(".card").classList;
    const light = cls.contains("ice") ? "#0E141B" : "#FFFFFF";
    app.querySelector(".bars").style.color = app.querySelector(".top").style.color = light;
    if (k === "cover") app.querySelector(".bars").style.color = "#C4162A", app.querySelector(".top").innerHTML = `<span></span><button data-pick style="background:#0E141B;border-radius:6px">Close</button>`;
    for (const n of [at + 1, at + 2]) {                 // have the next photos ready
      const x = W.teams[team].cards[deck[n]];
      [x, ...((x && (x.suspects || x.table || x.rows || x.top)) || [])].forEach(p => { if (p && p.img) new Image().src = p.img; });
    }
  }
  function next() {
    const k = deck[at];
    if ((k === "dud" || k === "rival") && !guessed[k]) { guessed[k] = "skip"; return draw(); }
    if (at < deck.length - 1) { at++; draw(); }
  }
  function prev() { if (at > 0) { at--; draw(); } }
  function open(t) {
    team = t; at = 0; guessed = {};
    deck = ORDER.filter(k => k === "cover" || W.teams[t].cards[k]);
    store.set("pww-wrapped-team", t);
    if (location.hash !== "#" + W.teams[t].num) history.pushState(null, "", "#" + W.teams[t].num);
    document.body.classList.add("playing");
    draw();
  }
  function picker() {
    team = null;
    document.body.classList.remove("playing");
    if (location.hash) history.pushState(null, "", location.pathname + location.search);
    const mine = store.get("pww-wrapped-team");
    app.innerHTML = `<div class="pick"><div class="pick-stripes"></div><h1>${label()}</h1>
      <p class="pick-lede">${W.through} weeks of your decisions, reviewed by a referee who doesn't like you. Pick your team.</p>
      <ul class="pick-grid">${Object.keys(W.teams).sort((a, b) => a.localeCompare(b)).map(t => `<li><button class="pick-btn ${t === mine ? "mine" : ""}" data-team="${esc(t)}"><img src="${logo(t)}" alt="">${esc(t)}</button></li>`).join("")}</ul>
      <a class="pick-back" href="./">Back to the results</a></div>`;
    scrollTo(0, 0);
  }

  // ── The picture to share: the penalty sheet, drawn at 1080 x 1350 ──
  function wrapText(g, s, w) {
    const out = [""];
    for (const x of s.split(" ")) { const t = (out[out.length - 1] + " " + x).trim(); if (g.measureText(t).width > w && out[out.length - 1]) out.push(x); else out[out.length - 1] = t; }
    return out;
  }
  const load = src => new Promise(r => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => r(i); i.onerror = () => r(null); i.src = src; });
  async function picture() {
    const T = W.teams[team].cards, c = T.sheet, cv = document.createElement("canvas"), g = cv.getContext("2d");
    cv.width = 1080; cv.height = 1350;
    const D = '"Sofia Sans Extra Condensed","Arial Narrow",sans-serif', B = '"Sofia Sans",sans-serif';
    await Promise.all([document.fonts.load("900 90px " + D), document.fonts.load("700 30px " + B), document.fonts.load("400 30px " + B)]).catch(() => {});
    g.fillStyle = "#C4162A"; g.fillRect(0, 0, 1080, 1350);
    for (let x = 0; x < 1080; x += 72) { g.fillStyle = "#0E141B"; g.fillRect(x, 0, 36, 70); g.fillStyle = "#fff"; g.fillRect(x + 36, 0, 36, 70); }
    const crest = await load(W.teams[team].logo);
    if (crest) { g.save(); g.beginPath(); g.arc(150, 200, 80, 0, 7); g.clip(); g.drawImage(crest, 70, 120, 160, 160); g.restore(); }
    g.fillStyle = "#FFDADF"; g.font = "700 34px " + B; g.fillText(label() + (T.type ? ": " + T.type.name : ""), 262, 160, 760);
    g.fillStyle = "#fff"; let fs = 110; do { g.font = `900 ${fs}px ${D}`; fs -= 4; } while (g.measureText(team).width > 750 && fs > 50);
    g.fillText(team, 262, 252);
    const rows = c.rows, rh = Math.min(118, 560 / rows.length), y0 = 330;
    g.fillStyle = "#fff"; g.fillRect(60, y0, 960, rh * rows.length + 190);
    rows.forEach(([n, d, m], i) => {
      const y = y0 + i * rh;
      g.fillStyle = "#0E141B"; g.font = "700 36px " + B; g.fillText(n, 96, y + rh * .47, 730);
      g.fillStyle = "#44525F"; g.font = "400 29px " + B; g.fillText(d, 96, y + rh * .82, 730);
      g.fillStyle = "#0E141B"; g.font = "900 72px " + D; g.textAlign = "right"; g.fillText(m || "–", 984, y + rh * .74); g.textAlign = "left";
      g.fillStyle = "#CBD6DE"; g.fillRect(96, y + rh - 1, 888, 2);
    });
    const yb = y0 + rh * rows.length;
    g.fillStyle = "#0E141B"; g.font = "700 36px " + B;
    g.fillText(c.rank === 1 ? "Dirtiest team in the league" : c.rank === 12 ? "Cleanest team in the league" : ord(c.rank) + " most in the league", 96, yb + 112);
    g.fillStyle = "#C4162A"; g.font = "900 170px " + D; g.textAlign = "right"; g.fillText(c.total + " min", 984, yb + 152); g.textAlign = "left";
    g.fillStyle = "#fff"; g.font = "700 40px " + B;
    wrapText(g, c.roast, 940).slice(0, 3).forEach((l, i) => g.fillText(l, 70, yb + 270 + i * 52));
    g.fillStyle = "#FFDADF"; g.font = "400 28px " + B; g.fillText("lacktoes.github.io/pww-hockey/wrapped.html", 70, 1312);
    return new Promise(r => cv.toBlob(r, "image/png"));
  }
  async function share(btn) {
    btn.disabled = true; btn.textContent = "Drawing…";
    try {
      const blob = await picture(), file = new File([blob], "pww-wrapped.png", { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia("(pointer: coarse)").matches) await navigator.share({ files: [file] });
      else { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "pww-wrapped.png"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
      btn.textContent = "Share this";
    } catch (e) { btn.textContent = e && e.name === "AbortError" ? "Share this" : "Couldn't share. Try again"; }
    btn.disabled = false;
  }

  let x0 = null, swiped = false;
  app.addEventListener("pointerdown", e => { x0 = e.clientX; swiped = false; });
  app.addEventListener("pointerup", e => {
    if (!team || x0 == null) return;
    const dx = e.clientX - x0; x0 = null;
    if (Math.abs(dx) > 45) { swiped = true; dx < 0 ? next() : prev(); }
  });
  app.addEventListener("click", e => {
    if (swiped) { swiped = false; return; }
    const b = e.target.closest("button, a");
    if (!b) { if (team) { const r = app.querySelector(".stage").getBoundingClientRect(); (e.clientX - r.left < r.width * 0.3 ? prev : next)(); } return; }
    if (b.dataset.team) open(b.dataset.team);
    else if (b.dataset.guess) { guessed[b.dataset.guess] = b.dataset.v; draw(); }
    else if ("pick" in b.dataset) picker();
    else if ("share" in b.dataset) share(b);
    else if ("next" in b.dataset) next();
    else if ("prev" in b.dataset) prev();
  });
  addEventListener("keydown", e => {
    if (!team) return;
    if (e.key === "ArrowRight") next(); else if (e.key === "ArrowLeft") prev(); else if (e.key === "Escape") picker();
  });
  const route = () => { const t = Object.keys(W.teams).find(t => "#" + W.teams[t].num === location.hash); t ? open(t) : picker(); };
  addEventListener("popstate", route);

  (async () => {
    try {
      const m = await (await fetch("wrapped.json", { cache: "no-cache" })).json();
      W = await (await fetch(m.file, { cache: "no-cache" })).json();
      document.title = "PWW Hockey " + label();
      route();
    } catch (e) { app.innerHTML = `<p class="loading">The referee has lost his notes. Reload to try again.</p>`; }
  })();
})();
