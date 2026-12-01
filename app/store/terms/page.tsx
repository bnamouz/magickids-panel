import { notFound } from 'next/navigation';
import { storeEnabled, storeServiceOpen } from '@/lib/store/flags';
import { storeLang, type StoreLang } from '@/lib/store/shared';
import { missingBusinessFields } from '@/lib/store/business';
import { storeCopy, storeDetailsCopy } from '@/components/store/store-copy';
import { storeTerms } from '@/components/store/store-terms-copy';
import { StoreBusinessText, StoreShell, storeHref } from '@/components/store/store-ui';

function TermsLine({ text, lang }: { text: string; lang: StoreLang }) {
  return <>{text.split(/(\[[^\]]+\]\(https:\/\/[^)]+\))/).map((part, i) => {
    const link = /^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/.exec(part);
    return link ? <a key={i} className="mks-link" href={link[2]}>{link[1]}</a>
      : <StoreBusinessText key={i} text={part} lang={lang} />;
  })}</>;
}

export default function TermsPage({ searchParams }: { searchParams: { lang?: string } }) {
  if (!storeServiceOpen()) notFound();
  const lang = storeLang(searchParams.lang), t = storeCopy[lang], terms = storeTerms[lang];
  return <StoreShell lang={lang} page="/store/terms" narrow salesOpen={storeEnabled()}>
    <article className="mks-card mks-panel mks-legal">
      <h1>{terms.title}</h1>
      {missingBusinessFields().length > 0 && <p className="mks-notice mks-caution">{storeDetailsCopy[lang].termsDraft}</p>}
      {terms.sections.map(({ heading, lines }, index) => <section key={heading} id={index === 5 ? 'privacy' : index === 4 ? 'cancel-policy' : undefined}>
        <h2>{heading}</h2>
        {lines[0].startsWith('- ') ? <ul className="list-disc space-y-1 ps-5">{lines.map(line => <li key={line}><TermsLine text={line.slice(2)} lang={lang} /></li>)}</ul>
          : lines.map(line => <p key={line}><TermsLine text={line} lang={lang} /></p>)}
        {index === 4 && <a className="mks-link w-fit" href={storeHref('/store/cancel', lang)}>{t.cancel}</a>}
      </section>)}
    </article>
  </StoreShell>;
}
