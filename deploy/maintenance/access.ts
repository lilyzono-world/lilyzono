// Runs on the maintenance access page: takes the key from the address, removes it
// from there and sends the form.
const key = location.hash.slice(1);
if (key) history.replaceState(null, '', location.pathname);
if (/^[a-f0-9]{64}$/.test(key)) {
  (document.getElementById('access-key') as HTMLInputElement).value = key;
  (document.querySelector('form') as HTMLFormElement).requestSubmit();
}
