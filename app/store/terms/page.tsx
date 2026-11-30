import { storeLang, type StoreLang } from '@/lib/store/shared';
import { STORE_BUSINESS } from '@/lib/store/business';
import { Fragment } from 'react';
import { storeCopy, storeDetailsCopy } from '@/components/store/store-copy';
import { storeTerms } from '@/components/store/store-terms-copy';
import { StoreShell, storeHref } from '@/components/store/store-ui';

function TermsLine({ text, pickupLang }: { text: string; pickupLang?: StoreLang }) {
  let unknown = 0;
  return <>{text.split(/(\[[^\]]+\]\(https:\/\/[^)]+\)|\[TODO-OWNER[^\]]*\]|\b(?:04-376-7285|054-402-0043)\b)/).map((part, i) => {
    const link = /^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/.exec(part);
    const pickupField = pickupLang && part === '[TODO-OWNER]' ? (unknown++ === 0 ? STORE_BUSINESS.pickup[pickupLang] : STORE_BUSINESS.pickup_hours) : null;
    return link ? <a key={i} className="mks-link" href={link[2]}>{link[1]}</a>
      : pickupField ? <bdi key={i}>{pickupField.todo ? 'TODO-OWNER' : pickupField.value}</bdi>
      : part.startsWith('[TODO-OWNER') ? <bdi key={i}>{part}</bdi>
      : /^(?:04-376-7285|054-402-0043)$/.test(part) ? <bdi dir="ltr" key={i}>{part}</bdi>
      : <Fragment key={i}>{part}</Fragment>;
  })}</>;
}

export default function TermsPage({ searchParams }: { searchParams: { lang?: string } }) {
  const lang = storeLang(searchParams.lang), t = storeCopy[lang], terms = storeTerms[lang];
  return <StoreShell lang={lang} page="/store/terms" narrow>
    <article className="mks-card mks-panel mks-legal">
      <h1>{terms.title}</h1>
      <p className="mks-notice mks-caution">{storeDetailsCopy[lang].termsDraft}</p>
      {terms.sections.map(({ heading, lines }, index) => <section key={heading} id={index === 5 ? 'privacy' : index === 4 ? 'cancel-policy' : undefined}>
        <h2>{heading}</h2>
        {lines[0].startsWith('- ') ? <ul className="list-disc space-y-1 ps-5">{lines.map(line => <li key={line}><TermsLine text={line.slice(2)} /></li>)}</ul>
          : lines.map(line => <p key={line}><TermsLine text={line} pickupLang={index === 3 ? lang : undefined} /></p>)}
        {index === 4 && <a className="mks-link w-fit" href={storeHref('/store/cancel', lang)}>{t.cancel}</a>}
      </section>)}
    </article>
  </StoreShell>;
}
