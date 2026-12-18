# Daily Buzz on Facebook

Each town can post a short version of its Daily Buzz to its own Facebook Page once a
day, at the town's email send time, with a link card to the site. The code is
`src/facebook.js`; the controls are in Admin > Daily Buzz > **Facebook Pages**.

Nothing posts until a Page is in `.env` **and** its daily switch is turned on.

## 1. The Page

1. Make the Page at facebook.com/pages/create (name "Telluride Buzz", category
   "News & media website"). Use the town logo as the profile picture and
   `https://telluride.buzz` as the website.
2. Optional but tidy: in business.facebook.com > Settings > Accounts > Pages, add the
   Page to the Mount M Technologies business portfolio.

## 2. A Meta app (once, shared by every town)

1. developers.facebook.com > My Apps > **Create app**.
2. Use case: **Manage everything on your Page** (Pages API). Connect it to the Mount M
   business portfolio when asked.
3. App settings > Basic: Privacy Policy URL `https://telluride.buzz/privacy`, Terms URL
   `https://telluride.buzz/terms`, contact email, app icon. Save.
4. If the app shows a Development / Live switch, publish it (Live). Posts made by an
   app that is still in development can be hidden from the public.

You only post to Pages you manage, so Standard Access is enough: no App Review and no
business verification.

## 3. A Page token that doesn't expire

1. developers.facebook.com/tools/explorer (Graph API Explorer). Pick the app, then
   "User Token", and add the permissions `pages_show_list`, `pages_read_engagement`,
   `pages_manage_posts`. Click **Generate Access Token** and allow the Page.
2. Open the token in the Access Token Debugger (the blue "i" next to it) and click
   **Extend Access Token**. Copy the long-lived user token it gives.
3. Back in the Explorer, paste that token and run `GET me/accounts`. Each Page in the
   answer has an `id` and an `access_token`. That Page token has **no expiry** (check it
   in the debugger: "Expires: Never").

## 4. The server

Add to `/opt/telluride-buzz/.env` (town id in capitals):

```
FACEBOOK_PAGE_ID_TELLURIDE=1234567890
FACEBOOK_PAGE_TOKEN_TELLURIDE=EAA...
```

then `cd /opt/telluride-buzz && docker compose up -d --force-recreate`.

Optional: `FACEBOOK_GRAPH_VERSION=v26.0` pins a different Graph API version.

## 5. Turn it on

Admin > Daily Buzz > Facebook Pages:

1. **Check Page** shows the Page's name if the token works.
2. **Preview** shows the post text.
3. **Post now** posts today's Buzz right away (it asks first).
4. Tick **Daily post** to post every day at the town's send time.

Every post (and every failure) shows in "Recent sends" with the kind "Facebook".

## When it breaks

- "token has expired or was revoked": the token dies if the person who made it changes
  their Facebook password, loses their Page role, or removes the app. Repeat step 3.
- Facebook may limit Pages that post the same link every day with little engagement;
  the post text changes daily, which helps.
