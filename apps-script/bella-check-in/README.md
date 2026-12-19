# Bella's Closet check-in (test version)

A front tablet, a staff screen and a website draft for Bella's Closet, a nonprofit boutique in Clarksville, Tennessee.
The pages are in `bella-b4dsxusdya/`; this folder is the Google Apps Script behind them, which lives inside one Google Sheet.
**Test version: made-up people only.**

- `bella-b4dsxusdya/tablet.html`: visitors sign in. Its code can only add a sign-in; it can't read anything.
- `bella-b4dsxusdya/staff.html`: who is waiting, past visits and limits, and logging items. Needs the staff code.
- `bella-b4dsxusdya/site/`: a draft website. Same code as the tablet. The code screen only keeps casual visitors out: the text is public here.
- The feedback helper (an AI) is for development only. The server turns it off when the script property `TEST` is `false`
  or no key is saved. It is sent what the person types and which screen they are on, never anything from the Sheet.
- Codes are kept as salted hashes and the API key as a script property. None of them belong in this repo.

Run the backend tests: `node --test apps-script/bella-check-in/test/backend.test.mjs`
