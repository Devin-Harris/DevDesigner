/** Chromium's stored-password credential (not in the DOM typings). */
type PasswordCredentialCtor = new (init: { id: string; password: string; name?: string }) => Credential;

/**
 * Ask the browser to remember a sign-in that just worked. Browsers guess this from the form
 * anyway, but a guess often misses when no page load follows; where the browser has a way to be
 * told, tell it. It still asks the person before saving.
 */
export async function offerToSaveCredentials(email: string, password: string, name?: string | null): Promise<void> {
   const Ctor = (globalThis as { PasswordCredential?: PasswordCredentialCtor }).PasswordCredential;
   if (!Ctor || !email || !password) return;
   try {
      await navigator.credentials.store(new Ctor({ id: email, password, ...(name ? { name } : {}) }));
   } catch {
      // Declined, or not allowed here: signing in worked either way.
   }
}
