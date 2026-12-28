/**
 * LinkedIn's profile as its two layouts build it, written by hand for the tests: made-up people, made-up class
 * names (LinkedIn's change with every release, so nothing may lean on them), the real order, roles and labels.
 */
export interface Person {
  slug: string;
  name: string;
  headline?: string;
  degree?: '1st' | '2nd' | '3rd';
  company?: string;
  mutual?: string;
  photo?: boolean;
  own?: boolean;
  /** words of the More button; '' leaves it out */
  more?: string;
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The older layout: an h1 in a section, More wrapped with its menu, a second set of buttons in a bar that sticks. */
export function classic(p: Person): string {
  const more = p.more ?? 'More';
  const actions = p.own
    ? `<button class="x1" aria-label="Open to"><span>Open to</span></button>
       <button class="x2"><span>Add profile section</span></button>
       <div class="x9"><button aria-label="More actions" aria-expanded="false"><span>More</span></button></div>`
    : `<div class="x3"><button class="x4" aria-label="Message ${esc(p.name)}"><span>Message</span></button></div>
       <button class="x5" aria-label="Follow ${esc(p.name)}"><span>Follow</span></button>
       ${
         more
           ? `<div class="x9"><button aria-label="${more === 'More' ? 'More actions' : more}" aria-expanded="false" type="button"><span>${more}</span></button>
              <div aria-hidden="true"><ul><li><div role="button">Send profile in a message</div></li></ul></div></div>`
           : ''
       }`;
  return `
  <header><nav><a href="/feed/">Home</a><button aria-label="More">More</button></nav></header>
  <div class="sticky" style="position: sticky; top: 52px"><h2>${esc(p.name)}</h2>
    <button aria-label="Message ${esc(p.name)}">Message</button><button aria-label="More actions">More</button></div>
  <main>
    <section class="a7">
      <div><img src="https://media.licdn.com/dms/image/v2/bg/profile-displaybackgroundimage-shrink" alt="Background">
      ${p.photo === false ? '' : `<button aria-label="${esc(p.name)}"><img src="https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-shrink_200_200/0/1" alt="${esc(p.name)}"></button>`}</div>
      <div class="b1"><div>
        <span><a href="/in/${p.slug}/overlay/about-this-profile/"><h1 class="q">${esc(p.name)}</h1></a></span>
        ${p.own ? '' : '<span class="pr">(She/Her)</span>'}
        ${p.degree ? `<span class="dist"><span class="visually-hidden">${p.degree} degree connection</span><span aria-hidden="true">· ${p.degree}</span></span>` : ''}
        </div>
        ${p.headline ? `<div class="hl">${esc(p.headline)}</div>` : ''}
        ${p.company ? `<ul><li><button aria-label="Current company: ${esc(p.company)}. Click to skip to experience card"><span>${esc(p.company)}</span></button></li></ul>` : ''}
        <div class="loc"><span>Boston, Massachusetts, United States</span> <span><a href="/in/${p.slug}/overlay/contact-info/">Contact info</a></span></div>
        ${p.mutual ? `<a href="/search/results/people/?facetNetwork=x"><img alt="Harris Rao" src="https://media.licdn.com/dms/image/v2/m1/profile-displayphoto-shrink_100/1"><span aria-hidden="true">${p.mutual}</span><span class="visually-hidden">${p.mutual}</span></a>` : ''}
      </div>
      <div class="row">${actions}</div>
    </section>
    <section><h2>Activity</h2><button aria-label="More">More</button><button>Show all posts</button></section>
    <aside><h2>People you may know</h2><section><h3>Sam Oh</h3><button aria-label="More actions">More</button></section></aside>
  </main>`;
}

/** The newer layout: no h1 and no section, plain divs, links as buttons, More as three dots. */
export function modern(p: Person): string {
  return `
  <div role="banner"><button aria-label="More">More</button></div>
  <div role="main"><div class="_1a"><div class="_2b"><div class="_3c">
      <div class="_ph"><img src="https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-scale_200/1" alt=""></div>
      <div class="_4d">
        <div><h2 class="_5e">${esc(p.name)}</h2>${p.degree ? `<p>· ${p.degree}</p>` : ''}</div>
        ${p.headline ? `<p>${esc(p.headline)}</p>` : ''}
        ${p.company ? `<div><a href="https://www.linkedin.com/company/123/"><p>${esc(p.company)}</p></a></div>` : ''}
        <div><p>Boston, Massachusetts</p><p>·</p><a href="/in/${p.slug}/overlay/contact-info/">Contact info</a></div>
        ${p.mutual ? `<a href="/search/results/people/?connectionOf=1"><p>${p.mutual}</p></a>` : ''}
        <div class="_row">
          ${
            p.own
              ? `<a href="/in/${p.slug}/edit/forms/intro/new/">Open to</a>`
              : `<a href="/messaging/compose/?profileUrn=urn%3Ali%3Afsd_profile%3AACoAAB1234567890123456789xyz&amp;recipient=ACoAAB1234567890123456789xyz&amp;interop=msgOverlay">Message</a>`
          }
          <div><div><button aria-label="More" aria-expanded="false"><svg></svg></button></div></div>
        </div>
      </div></div></div></div>
    <div><h2>Highlights</h2><button aria-label="More">…</button></div>
  </div>`;
}

export function show(html: string, name: string, path = '/in/ana-li/') {
  document.body.innerHTML = html;
  document.title = `(2) ${name} | LinkedIn`;
  history.replaceState(null, '', path);
}
