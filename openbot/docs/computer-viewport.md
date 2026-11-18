# Responsive browser QA

Browser-enabled specialists can call `computer_set_viewport({width:390,height:844})`
through the normal computer gateway. Both dimensions are integer CSS pixels in
the inclusive range 320–2560. The authenticated API route is
`POST /api/computers/:botId/viewport`; the internal computer route is `POST /viewport`.

Save the returned `previous` dimensions and pass them back to restore the view.
After resizing, take a new snapshot before clicking element references. A failed
or cancelled resize can have partially changed the browser; inspect its actual
state rather than treating the failure as a successful restore.

The setting belongs to the live Bot profile, applies to newly selected tabs before
use, and resets to 1280×800 on browser restart. Cookies, URL and page state are not
recreated. A human handoff blocks resizing, including automatic inheritance on a
new tab. The existing browser capability, ownership, policy, audit and approval
boundaries remain in force; this adds no shell or network permission.

This is **Chromium responsive viewport testing**, not touch, mobile user-agent,
device-pixel-ratio, Safari or WebKit emulation. Report that limitation in QA.

The opt-in regression `agent-computer/tests/viewport-browser.test.ts` launches its
own native HTTP process, local synthetic page and isolated profiles. Run with
`OPENBOT_COMPUTER_BROWSER=1`; it checks actual PNG dimensions, CSS layout, restored
session, per-Bot isolation, popup inheritance, stale references and handoff refusal.
