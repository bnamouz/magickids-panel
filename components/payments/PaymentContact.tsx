const phone = '054-402-0043';

export default function PaymentContact({ label }: { label: string }) {
  const text = label.replace(phone, '').trim();
  const parts = text.match(/^(.*?)(WhatsApp)(.*)$/u);
  return <a className="inline-flex max-w-full flex-wrap items-baseline gap-x-1 justify-self-start text-sm font-semibold text-teal-800 underline"
    href="https://wa.me/972544020043" aria-label={`${text} ${phone}`}>
    <span>{parts ? <>{parts[1]}<bdi dir="ltr">{parts[2]}</bdi>{parts[3]}</> : text}</span>
    <bdi dir="ltr">{phone}</bdi>
  </a>;
}
