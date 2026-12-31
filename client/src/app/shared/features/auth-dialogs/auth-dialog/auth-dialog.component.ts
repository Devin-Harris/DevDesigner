import {
   afterNextRender,
   ChangeDetectionStrategy,
   Component,
   computed,
   ElementRef,
   inject,
   Injector,
   signal,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { formSignal } from 'ngx-form-signal';
import type { OAuthProviderId, OAuthProviderInfo } from '@devdesigner/shared';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AuthService } from '../../../../core/auth/auth.service';
import { InputComponent } from '../../../ui/components/input/input.component';

/**
 * `link`: a Google/GitHub sign-in matched a password account, which must confirm its password
 * once. `forgot`: ask for a reset link; `sent`: it is on its way.
 */
type Mode = 'login' | 'register' | 'link' | 'forgot' | 'sent';

const TITLES: Readonly<Record<Mode, string>> = {
   login: 'Sign in',
   register: 'Create account',
   link: 'Connect',
   forgot: 'Reset your password',
   sent: 'Check your email',
};
const ACTIONS: Readonly<Record<Mode, string>> = {
   login: 'Sign in',
   register: 'Create account',
   link: 'Connect and sign in',
   forgot: 'Send reset link',
   sent: 'Done',
};

/**
 * Sign-in / create-account dialog. One dialog toggles between its modes so the flow stays
 * lightweight. On success it closes with `true`; the opener refreshes the project list for the
 * new identity. Anonymous use continues to work, so this is never forced.
 *
 * It is a real form with named, labelled fields, so browsers and password managers offer to
 * save the sign-in and fill it in next time. What is wrong is said on submit: a button disabled
 * until the form is valid would stay so after an autofill the page is not told about.
 */
@Component({
   selector: 'dd-auth-dialog',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [ReactiveFormsModule, MatDialogModule, MatProgressSpinnerModule, InputComponent],
   templateUrl: './auth-dialog.component.html',
   styleUrl: './auth-dialog.component.scss',
})
export class AuthDialogComponent {
   private readonly auth = inject(AuthService);
   private readonly injector = inject(Injector);
   private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
   private readonly dialogRef = inject(MatDialogRef<AuthDialogComponent, boolean>);

   protected readonly mode$ = signal<Mode>(
      this.auth.oauthLink$() ? 'link' : this.auth.setupToken$() ? 'register' : 'login'
   );
   protected readonly isLink$ = computed(() => this.mode$() === 'link');
   protected readonly linkProvider$ = computed(() => this.auth.oauthLink$()?.provider ?? 'Google');
   protected readonly isSetup$ = computed(() => this.mode$() === 'register' && this.auth.setupToken$() !== null);
   protected readonly form = new FormGroup({
      displayName: new FormControl('', { nonNullable: true }),
      email: new FormControl('', { nonNullable: true }),
      password: new FormControl('', { nonNullable: true }),
   });
   private readonly form$ = formSignal(this.form);
   protected readonly email$ = computed(() => (this.form$.value()?.email ?? '').trim());
   protected readonly busy$ = signal(false);
   protected readonly error$ = signal<string | null>(this.auth.oauthError$());
   protected readonly providers$ = signal<OAuthProviderInfo[]>([]);
   /** This server can mail reset links. */
   protected readonly canReset$ = signal(false);

   protected readonly isRegister$ = computed(() => this.mode$() === 'register');
   protected readonly title$ = computed(() => {
      const title = TITLES[this.mode$()];
      return this.isLink$() ? `${title} ${this.linkProvider$()}` : title;
   });
   protected readonly submitLabel$ = computed(() => ACTIONS[this.mode$()]);

   constructor() {
      this.auth.oauthError$.set(null);
      void this.auth.oauthProviders().then((list) => this.providers$.set(list));
      void this.auth.canResetPassword().then((can) => this.canReset$.set(can));
   }

   protected signInWith(provider: OAuthProviderId): void {
      this.busy$.set(true);
      void this.auth.startOAuth(provider);
   }

   /** Leave the connect step: the provider sign-in is dropped. */
   protected cancelLink(): void {
      this.auth.oauthLink$.set(null);
      this.show('login');
   }

   protected show(mode: Mode): void {
      this.mode$.set(mode);
      this.error$.set(null);
      // The link that was clicked is gone; go on typing in the first field that needs something.
      afterNextRender(
         () => {
            const fields = [...this.host.nativeElement.querySelectorAll('input')];
            (fields.find((f) => !f.value && f.name !== 'name') ?? fields[0])?.focus();
         },
         { injector: this.injector }
      );
   }

   /** What is missing before the form can be sent; null when nothing is. */
   private problem(): string | null {
      const mode = this.mode$();
      const { email, password } = this.form.getRawValue();
      if (mode !== 'link' && !/^\S+@\S+$/.test(email.trim())) return 'Enter your email address.';
      if (mode === 'forgot') return null;
      if (!password) return 'Enter your password.';
      return mode === 'register' && password.length < 8 ? 'Use at least 8 characters for the password.' : null;
   }

   protected async submit(): Promise<void> {
      if (this.busy$()) return;
      const mode = this.mode$();
      if (mode === 'sent') {
         this.dialogRef.close(false);
         return;
      }
      const problem = this.problem();
      this.error$.set(problem);
      if (problem) return;
      this.busy$.set(true);
      const { email, password, displayName } = this.form.getRawValue();
      try {
         if (mode === 'forgot') {
            await this.auth.requestPasswordReset(email.trim());
            this.mode$.set('sent');
            return;
         }
         if (mode === 'link') await this.auth.linkOAuth(password);
         else if (mode === 'login') await this.auth.login({ email: email.trim(), password });
         else {
            await this.auth.register({ email: email.trim(), password, displayName: displayName.trim() || undefined });
         }
         this.dialogRef.close(true);
      } catch (err) {
         this.error$.set(messageOf(err));
      } finally {
         this.busy$.set(false);
      }
   }
}

/** Pull a readable message out of an HttpErrorResponse (string or string[]). */
function messageOf(err: unknown): string {
   const body = (err as { error?: { message?: unknown } })?.error;
   const message = body?.message;
   if (Array.isArray(message)) {
      return message.join(' ');
   }
   if (typeof message === 'string') {
      return message;
   }
   return 'Something went wrong. Please try again.';
}
