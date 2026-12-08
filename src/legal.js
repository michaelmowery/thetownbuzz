// Privacy Policy, Terms of Use and Acceptable Use Policy.
//
// One set of documents covers thetown.buzz and every town site on it (telluride.thetown.buzz,
// custom domains like telluride.buzz). Each page is served at the same path on every host:
// /privacy, /terms, /acceptable-use (public/legal.html is the page around the text).
//
// Change the facts at the top (who runs the service, contact, dates) rather than the text.
// When the site starts collecting something new (sign-up, newsletter, payments), update the
// Privacy Policy here BEFORE that ships, and move LAST_UPDATED.

export const LEGAL = {
  operator: 'Mount M Technologies, LLC',
  state: 'Colorado',
  contactEmail: 'telluridebuzz@gmail.com',
  minAge: 13,
  lastUpdated: 'December 8, 2026',
};

const L = LEGAL;
const mail = `<a href="mailto:${L.contactEmail}">${L.contactEmail}</a>`;

const privacy = `
<p class="lede">thetown.buzz is built to work without knowing who you are. Accounts are optional, there are no ads and no tracking cookies, and we do not sell or share personal information. If you sign in or sign up for our daily email, we keep your email address for that and nothing else.</p>
<p>This policy explains what little we do collect on thetown.buzz and every town site on it (for example telluride.thetown.buzz and telluride.buzz), together "the Service". The Service is run by ${L.operator} ("we", "us").</p>

<h2>What we collect</h2>
<h3>Visit counts</h3>
<p>We count page views and a few taps (which tab you opened, which post or listing you followed, whether you turned alerts on) so we know which towns, tabs and sources people use. We use Umami, an open-source counter we run on our own server. It sets no cookies and does not build a profile of you. Your IP address is used only to estimate a rough location (country, region and city) and to tell one visit from another for that day; the address itself is not stored. If your browser sends Do Not Track, nothing is counted.</p>
<h3>Server logs</h3>
<p>Like any website, our server sees your IP address, browser type and the page you asked for. We keep these logs for a short time to keep the Service running and secure (for example, to stop abuse), and then delete them.</p>
<h3>Settings on your device</h3>
<p>Your preferences (color theme, hidden tiles, your chosen town, places you picked to compare, listings you hearted) are saved in your own browser's storage. Unless you sign in (below), they never leave your device. Towns you pin are kept in one small cookie on thetown.buzz so every town site shows the same pins. It holds only town names; your browser sends it with each page request, and we don't use it to track you. Clearing your browser's site data removes all of these.</p>
<h3>Alerts on your phone</h3>
<p>If you turn on alerts, your browser gives us an anonymous delivery address from its push service (Apple, Google or Mozilla, depending on your browser) and we store it with the town you chose. It does not include your name, email or phone number. Turn alerts off, or remove the site's notification permission, and we delete it. We also delete addresses that stop working.</p>
<h3>Feedback and suggestions</h3>
<p>The Feedback, Report a problem and Suggest buttons open our own form. We keep what you send (and your name and email, only if you choose to give them), which site you sent it from and the page you came from, on our own server. If you email us instead, we receive your email address and message. We use these only to answer you and to improve the Service, and we delete messages once we no longer need them.</p>
<h3>Editor and admin accounts</h3>
<p>People who help run town sites have accounts. For them we store a name, an email address, a hashed password (never the password itself), which towns they edit, and a sign-in cookie that keeps them signed in.</p>
<h3>The Daily Buzz email</h3>
<p>If you sign up for the Daily Buzz, a morning email about one town, we store your email address, the town you chose, when you signed up and confirmed, and when we last emailed you. We first send one email asking you to confirm; nothing else is sent until you do, and unconfirmed sign-ups are deleted after 7 days. We use your address only to send the email you asked for. Every email has an unsubscribe link that works in one click; after you unsubscribe we keep a record that you did, so we never email you by mistake, and you can ask us to delete it. We don't track whether you open the email or which links you click.</p>
<p>We send these emails, and sign-in emails, through Resend, which receives your email address and the email's content in order to deliver it, and tells us if an address bounces or marks our email as spam so we can stop sending to it (<a href="https://resend.com/legal/privacy-policy" target="_blank" rel="noopener">Resend's privacy policy</a>).</p>
<h3>Your account (optional)</h3>
<p>You can use every part of the Service without an account. If you choose to sign in (Settings, the gear icon), it is so your settings follow you to your other phones and computers. For that we store:</p>
<ul>
  <li><strong>Your email address</strong>, when you created the account and when you last signed in. There is no password: each sign-in sends a one-time code and link to your email, through Resend (below). We keep a record of each sign-in email for a day, to stop abuse, and only a scrambled (hashed) copy of the code.</li>
  <li><strong>Your settings</strong>: hearted listings, pinned towns, color picks, hidden tiles and the towns you compare, with when each last changed.</li>
  <li><strong>Your signed-in devices</strong>: a cookie that keeps you signed in for 60 days (stored by us only as a hash), and a short label for each device, like "iPhone · Safari", with when it was last used, so you can see where you are signed in.</li>
</ul>
<p>We use this only to sign you in and keep your settings in step across your devices. We don't use it to track what you read, and we don't send you email you didn't ask for. In Settings you can download everything we hold about your account, sign out on every device, or delete your account; deleting removes your account, settings and sign-ins right away (copies in our backups are deleted as those backups age out, within about 6 months). Signing up for the Daily Buzz is separate from your account: unsubscribe from the email itself.</p>

<h2>Other services your browser talks to</h2>
<p>Some parts of the page are loaded straight from other companies, so they see your IP address and browser type when you visit:</p>
<ul>
  <li><strong>Google Fonts</strong> supplies the site's typefaces (<a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Google's privacy policy</a>).</li>
  <li><strong>OpenStreetMap</strong> supplies the road map tiles (<a href="https://osmfoundation.org/wiki/Privacy_Policy" target="_blank" rel="noopener">OSM privacy policy</a>).</li>
  <li><strong>News and event sources</strong>: some posts in the live feed show the story's picture, loaded straight from the publisher's own website. We ask your browser not to tell them which page of ours it came from.</li>
</ul>
<p>When you follow a link to a source, a map or a business, you leave the Service and that site's own privacy policy applies.</p>

<h2>How we use it, and who else gets it</h2>
<p>We use the information above only to run, secure and improve the Service and to answer you. We do not sell it, rent it, or share it for advertising. We share it only with the companies that help us run the Service (our hosting provider and our email delivery service, Resend), when the law requires it, or to protect the Service and its users. If the Service is ever sold or transferred, this policy will still apply to what we already hold.</p>
<p>Sponsored listings are paid for by businesses, but sponsors get no information about you. We may tell a sponsor how many times their listing was viewed or tapped, never who tapped it.</p>

<h2>Children</h2>
<p>The Service is a general-audience local news and information site, not directed at children under ${L.minAge}. We do not knowingly collect personal information from children under ${L.minAge}. If you believe a child has sent us personal information, email ${mail} and we will delete it.</p>

<h2>Your choices and rights</h2>
<ul>
  <li>Turn on Do Not Track to stop visit counts.</li>
  <li>Turn alerts off in Settings, or in your browser's site settings.</li>
  <li>Unsubscribe from the Daily Buzz with the link at the bottom of any email.</li>
  <li>Clear your browser's site data to remove your saved preferences.</li>
  <li>If you have an account: download your data, sign out everywhere, or delete it, in Settings.</li>
  <li>Email ${mail} to ask what we hold about you, to correct it, or to delete it. We will answer within 30 days. Depending on where you live (for example Colorado, California or the EU), you may have further rights under local law; we will honor them.</li>
</ul>

<h2>Security and where data is kept</h2>
<p>The Service runs on servers we rent from Hetzner. Pages are served over encrypted connections (HTTPS), admin passwords and sign-in codes and cookies are stored only as hashes, and access to the servers is limited to us. No system is perfectly secure, but we keep as little as possible so there is little to lose. If you use the Service from outside the United States, your information is handled in the United States and wherever our providers run their servers.</p>

<h2>Changes</h2>
<p>If we change this policy, we will post the new version here and change the date at the top. If a change affects what we collect, we will say so on the site before it takes effect.</p>

<h2>Contact</h2>
<p>${L.operator}, ${L.state}. Email ${mail}.</p>
`;

const terms = `
<p class="lede">These terms are the agreement between you and ${L.operator} ("we", "us") for using thetown.buzz and every town site on it (together "the Service"). By using the Service you agree to them, to the <a href="/privacy">Privacy Policy</a> and to the <a href="/acceptable-use">Acceptable Use Policy</a>.</p>

<h2>What the Service is</h2>
<p>The Service gathers weather, road conditions, ski reports, public alerts, local news, events and a local business guide in one place. Almost all of it comes from other organizations: government agencies, ski areas, news outlets and the businesses themselves. Every post links to where it came from. We do not write or edit the news, and we show alerts as the agency issued them.</p>

<h2>Not an emergency service</h2>
<p><strong>The Service is not an emergency service and must not be your only source of safety information.</strong> Alerts, road conditions and weather can be late, incomplete, missing or wrong, and push notifications may not arrive. In an emergency, call 911. Before you travel, check the official source (for example the National Weather Service, the state department of transportation, or your county's emergency alerts).</p>

<h2>Information from others</h2>
<p>We show information from third parties as it is, and we cannot check all of it. We are not responsible for its accuracy, for the sources' websites, or for any business, event or service listed. A listing, including a sponsored one, is not an endorsement. The Service is independent and is not affiliated with the agencies, ski areas, news outlets or businesses whose information it shows, unless we say so.</p>
<p>Some data comes with its own terms. Colorado road data comes from the Colorado Department of Transportation (CDOT) and is shown subject to CDOT's disclaimer, which appears with that data. New Mexico road data comes from the New Mexico Department of Transportation (NMRoads). Map data is &copy; OpenStreetMap contributors.</p>

<h2>Sponsored listings</h2>
<p>Some business listings are sponsored, which means the business paid for them. Sponsored listings are always labeled "Sponsored" and never appear among emergency information. Sponsorship does not change the news, alerts or road information we show. Businesses that sponsor a listing are responsible for what their listing says, and agree to our <a href="/acceptable-use">Acceptable Use Policy</a> and any separate sponsorship agreement with us.</p>

<h2>Using the Service</h2>
<p>You may use the Service for your own personal, non-commercial use, as long as you follow these terms and the <a href="/acceptable-use">Acceptable Use Policy</a>. You must be at least ${L.minAge} years old to use it. The Service is free; we may add paid features later, and if we do, their price and terms will be shown before you pay.</p>

<h2>Accounts</h2>
<p>If you have an account (today, only editors and admins do), keep your password private and tell us right away if you think someone else has used it. You are responsible for what happens under your account. Editors are responsible for the sources, listings and messages they add, and must follow the <a href="/acceptable-use">Acceptable Use Policy</a>. We may suspend or remove an account at any time, for example to protect the Service or its users.</p>

<h2>What you send us</h2>
<p>When you send feedback, a suggestion, a correction or a listing, you let us use, edit and publish it on the Service without paying you, and you confirm you have the right to send it. Please don't send anything confidential. We may decide not to use it.</p>

<h2>Our content</h2>
<p>The Service's design, code, logos and the way information is arranged belong to us. Third-party content belongs to its owners. Headlines, short summaries and story pictures are shown with a link back to the original; to read or reuse an article, go to its publisher.</p>

<h2>Copyright complaints</h2>
<p>If you believe something on the Service infringes your copyright, email ${mail} with: the work you own, the page or item on the Service, your contact details, a statement that you believe in good faith the use is not authorized, and a statement, under penalty of perjury, that your notice is accurate and that you are the owner or authorized to act for the owner, with your physical or electronic signature. We will remove or disable the item promptly. Publishers can also ask us to stop showing their content at any time, and we will.</p>

<h2>Disclaimers</h2>
<p>THE SERVICE AND EVERYTHING ON IT ARE PROVIDED "AS IS" AND "AS AVAILABLE", WITHOUT WARRANTIES OF ANY KIND, WHETHER EXPRESS OR IMPLIED, INCLUDING WARRANTIES OF ACCURACY, TIMELINESS, AVAILABILITY, MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NON-INFRINGEMENT. We do not promise the Service will be accurate, up to date, uninterrupted or error-free. You use it at your own risk.</p>

<h2>Limit of liability</h2>
<p>TO THE FULLEST EXTENT THE LAW ALLOWS, ${L.operator.toUpperCase()} AND ITS OWNERS, EDITORS AND PARTNERS ARE NOT LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, OR FOR ANY LOSS, INJURY OR DAMAGE THAT COMES FROM RELYING ON INFORMATION SHOWN ON THE SERVICE (INCLUDING WEATHER, ROAD, AVALANCHE, SNOW OR ALERT INFORMATION) OR FROM THE SERVICE BEING LATE, WRONG OR UNAVAILABLE. OUR TOTAL LIABILITY FOR ANY CLAIM ABOUT THE SERVICE IS LIMITED TO ONE HUNDRED U.S. DOLLARS ($100) OR WHAT YOU PAID US IN THE TWELVE MONTHS BEFORE THE CLAIM, WHICHEVER IS MORE. Some places do not allow some of these limits, so they may not all apply to you.</p>

<h2>Indemnity</h2>
<p>If you break these terms or the Acceptable Use Policy, or send us content you had no right to send, and someone makes a claim against us because of it, you agree to cover our reasonable costs of that claim, including legal fees.</p>

<h2>Ending access</h2>
<p>You can stop using the Service at any time. We may change, pause or end the Service, or any town site, at any time, and may block anyone who breaks these terms. The sections on what you send us, our content, disclaimers, limit of liability, indemnity and governing law continue after that.</p>

<h2>Governing law</h2>
<p>These terms are governed by the laws of the State of ${L.state}, without regard to its conflict-of-law rules. Any dispute about the Service will be decided in the state or federal courts located in ${L.state}, and you and we agree to those courts' jurisdiction. Before going to court, please email us first so we can try to fix it.</p>

<h2>Changes to these terms</h2>
<p>We may update these terms. We will post the new version here and change the date at the top; if a change is significant, we will also note it on the site. Using the Service after a change means you accept the new terms.</p>

<h2>Everything else</h2>
<p>These terms, the Privacy Policy and the Acceptable Use Policy are the whole agreement between you and us about the Service. If part of them can't be enforced, the rest still applies. If we don't enforce a part right away, we can still enforce it later. You may not transfer these terms; we may transfer them if the Service is sold or reorganized.</p>

<h2>Contact</h2>
<p>${L.operator}, ${L.state}. Email ${mail}.</p>
`;

const acceptableUse = `
<p class="lede">thetown.buzz is a shared, community resource. This policy says what is not allowed on it. It applies to everyone: visitors, people who send feedback or suggestions, editors and admins, and businesses with listings, including sponsored ones. It is part of our <a href="/terms">Terms of Use</a>.</p>

<h2>Don't misuse the Service</h2>
<ul>
  <li>Don't break, overload or probe the Service: no attacks, no attempts to get around security or sign-in, and no testing for weaknesses without our written permission.</li>
  <li>Don't scrape or copy the Service in bulk, or use automated tools that put a heavy load on it. Our sources publish their own feeds; go to them directly. Reasonable use by search engines that follow our robots.txt is fine.</li>
  <li>Don't use the Service, or its data, to build a competing product, or to train AI models, without our written permission.</li>
  <li>Don't flood the feedback and suggestion forms, and don't send spam, junk or automated submissions.</li>
  <li>Don't pretend to be someone else, or to be an agency, official source or business you don't represent.</li>
  <li>Don't frame the Service, or present its pages or alerts as your own or as official.</li>
</ul>

<h2>Don't send or post harmful content</h2>
<p>Whether in a suggestion, a correction, a listing, a sponsored listing, or (for editors) a source, resource or site message, don't submit anything that is:</p>
<ul>
  <li>False or misleading, especially about safety, emergencies, roads or weather, or that could make someone think there is an emergency when there isn't.</li>
  <li>Illegal, or that promotes illegal activity.</li>
  <li>Hateful, harassing, threatening or violent, or that targets people because of who they are.</li>
  <li>Sexually explicit, or harmful to minors.</li>
  <li>Someone else's private information (home address, phone number, photos) shared without their permission.</li>
  <li>Defamatory, or that infringes someone's copyright, trademark or other rights.</li>
  <li>Malware, phishing, or links to either.</li>
</ul>

<h2>Editors and admins</h2>
<ul>
  <li>Add only sources and listings you believe are accurate and appropriate for the town, and that are allowed to be shown (respect each source's terms and any request to stop).</li>
  <li>Keep official alerts as the agency issued them. Don't rewrite or embellish them.</li>
  <li>Never present sponsored or paid content as news, official information or an emergency listing, and never remove the "Sponsored" label.</li>
  <li>Use site messages only for real information about the town or the Service.</li>
  <li>Keep your sign-in to yourself and use your access only for the towns you edit.</li>
</ul>

<h2>Businesses and sponsored listings</h2>
<ul>
  <li>Keep your listing accurate: name, address, hours, phone and website.</li>
  <li>Don't make false claims about your business or about anyone else's.</li>
  <li>Your listing must follow the law, including advertising and consumer-protection law, and any license your business needs.</li>
  <li>We may edit, reject or remove a listing that breaks this policy, and may end a sponsorship that breaks it.</li>
</ul>

<h2>What we do about it</h2>
<p>We may remove content, refuse submissions, block access, or suspend or close accounts, with or without notice, if we believe this policy has been broken. Where we must, we will report illegal activity to the authorities.</p>

<h2>Report a problem</h2>
<p>If you see something on the Service that breaks this policy, or is wrong, tell us with the Report a problem button or email ${mail}.</p>
`;

/** The three pages, by path. */
export const LEGAL_PAGES = [
  { path: '/privacy', label: 'Privacy', title: 'Privacy Policy', description: 'What thetown.buzz collects (very little), why, and your choices.', body: privacy },
  { path: '/terms', label: 'Terms', title: 'Terms of Use', description: 'The terms for using thetown.buzz and its town sites.', body: terms },
  { path: '/acceptable-use', label: 'Acceptable use', title: 'Acceptable Use Policy', description: 'What is and is not allowed on thetown.buzz.', body: acceptableUse },
];
export const legalFor = (p) => LEGAL_PAGES.find((g) => g.path === p) || null;

/** Footer links to the three pages. */
export const legalLinks = () => LEGAL_PAGES.map((g) => `<a href="${g.path}">${g.label}</a>`).join(' · ');

/** Links between the three pages (top of each). */
export function legalNav(current = '') {
  return `<nav class="guide-nav" aria-label="Policies">${LEGAL_PAGES.map((g) =>
    `<a href="${g.path}"${g.path === current ? ' aria-current="page"' : ''}>${g.title}</a>`).join('')}</nav>`;
}
