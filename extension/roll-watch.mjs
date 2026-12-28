// "Roll in VTT", the way back. This function runs inside the DM's AboveVTT page
// (chrome.scripting, world MAIN), so it must stay self-contained: nothing from
// outside its own body exists there.
//
// AboveVTT has two ways to show a roll, and the DM's page sees both, whoever
// clicked (AboveVTT 1.63):
//   - its 3D dice: a "dice/roll/fulfilled" message, handed to
//     diceRoller.ddbonmessage for the rolls made here and for those of others;
//   - 3D dice off, or its other dice roller: a ready-made line, handed to
//     MB.handle_injected_data, with the dice written in its title attribute.
// It listens to both, keeps only the rolls whose title carries one of our tags
// ("… #K7Q"), and passes the dice on to content.js. It never changes a message,
// never rolls, and a fault here never stops AboveVTT's own work.
export const watchRolls = () => {
  const TAG = /#[A-HJKMNP-Z2-9]{3}(?![A-Za-z0-9])/i;
  // AboveVTT hands some messages over twice (its log is redrawn, a network echo): each one is told once
  const told = new Set();
  const say = (message, roll) => {
    if (message.id && told.has(message.id)) return;
    told.add(message.id);
    window.postMessage({ type: "fh-linked-roll", roll }, window.location.origin);
  };

  const fromDice = (message) => {
    const title = message?.data?.action;
    const roll = message?.eventType === "dice/roll/fulfilled" && TAG.test(title || "") ? message.data.rolls?.[0] : null;
    if (!roll) return;
    const dice = (roll.diceNotation?.set || []).flatMap((set) =>
      (set.dice || []).map((d) => ({ f: Number(String(d.dieType || set.dieType).replace(/^d/i, "")), v: Number(d.dieValue), out: d.useInTotal === false })),
    );
    say(message, { title, total: roll.result?.total, dice, by: message.data.context?.name || "", expr: roll.diceNotationStr || "" });
  };

  // title='2d20kh1+7<br>[5d, 14]+7 = 21' : the dice in order, "d" = dropped, "^" = raised to a floor
  const fromLine = (message) => {
    const line = message?.data?.injected_data;
    if (!line || !TAG.test(line.rollTitle || "")) return;
    let html = String(line.text || "");
    if (html.startsWith("base64") && typeof window.MB.decode_message_text === "function") html = window.MB.decode_message_text(html);
    const [, expr = "", output = ""] = html.match(/title='([^']*?)<br>([^']*)'/) || [];
    const faces = [...expr.matchAll(/d(\d+)/g)].map((m) => Number(m[1]));
    const dice = [...output.replace(/^2\*\[/, "").matchAll(/\[([^\]]*)\]/g)].flatMap((m, i) =>
      m[1].split(",").map((d) => ({ f: faces[i], v: parseInt(d, 10), out: /d/.test(d) })),
    );
    say(message, { title: line.rollTitle, total: line.result, dice, by: line.player || "", expr });
  };

  const listen = (owner, name, hear) => {
    const own = owner?.[name];
    if (typeof own !== "function") return false;
    if (own.fhWatch) return true;
    const heard = function (...args) {
      try {
        hear(args[0]);
      } catch {
        /* the roll stays in AboveVTT's log; only the way back is missing */
      }
      return own.apply(this, args);
    };
    heard.fhWatch = true;
    owner[name] = heard;
    return true;
  };

  const dice = listen(window.diceRoller, "ddbonmessage", (event) => {
    if (typeof event?.data === "string" && event.data.includes("fulfilled")) fromDice(JSON.parse(event.data));
  });
  const line = listen(window.MB, "handle_injected_data", fromLine);
  return { dice, line };
};
