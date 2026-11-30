const UPAY_ACTION = 'https://app.upay.co.il/API6/clientsecure/redirectpage.php';

/** Leave this site via a top-level POST to the only supported checkout origin. */
export function submitHostedCheckout(result: unknown) {
  if (!result || typeof result !== 'object') throw new Error('invalid_checkout');
  const { action, fields } = result as Record<string, unknown>;
  if (action !== UPAY_ACTION || !fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new Error('invalid_checkout');
  }
  const entries = Object.entries(fields);
  if (!entries.length || entries.some(([name, value]) => !/^[a-z]+$/.test(name) || typeof value !== 'string')) {
    throw new Error('invalid_checkout');
  }
  const form = document.createElement('form');
  form.hidden = true;
  form.method = 'POST';
  form.action = UPAY_ACTION;
  form.target = '_top';
  for (const [name, value] of entries) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value as string;
    form.append(input);
  }
  document.body.append(form);
  try { HTMLFormElement.prototype.submit.call(form); }
  finally { form.remove(); }
}
