import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import type { PasswordResetInfo } from '@devdesigner/shared';
import { AuthService } from '../../core/auth/auth.service';
import { AccountDialogsService } from '../../shared/features/auth-dialogs/account-dialogs.service';
import { CheckboxComponent } from '../../shared/ui/components/checkbox/checkbox.component';
import { InputComponent } from '../../shared/ui/components/input/input.component';

/**
 * The page behind a "forgot password" link (/reset-password#token=...). Setting the password
 * signs in here and signs out everywhere else.
 */
@Component({
   selector: 'dd-reset-password',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [ReactiveFormsModule, InputComponent, CheckboxComponent],
   templateUrl: './reset-password.component.html',
   styleUrl: './reset-password.component.scss',
})
export class ResetPasswordComponent {
   private readonly auth = inject(AuthService);
   private readonly router = inject(Router);
   private readonly snackBar = inject(MatSnackBar);
   private readonly accountDialogs = inject(AccountDialogsService);

   private readonly token = takeToken();
   /** The account the link is for; null until known (or when the link does not work). */
   protected readonly info$ = signal<PasswordResetInfo | null>(null);
   protected readonly checking$ = signal(true);
   protected readonly busy$ = signal(false);
   protected readonly error$ = signal<string | null>(null);
   protected readonly form = new FormGroup({
      email: new FormControl('', { nonNullable: true }),
      password: new FormControl('', { nonNullable: true }),
      revokeTokens: new FormControl(false, { nonNullable: true }),
   });

   constructor() {
      void this.check();
   }

   private async check(): Promise<void> {
      try {
         const info = await this.auth.checkPasswordReset(this.token);
         this.form.controls.email.setValue(info.email);
         this.info$.set(info);
      } catch (err) {
         this.error$.set(messageOf(err, 'This link does not work. Ask for a new one.'));
      } finally {
         this.checking$.set(false);
      }
   }

   protected async submit(): Promise<void> {
      if (this.busy$()) return;
      const { password, revokeTokens } = this.form.getRawValue();
      if (password.length < 8) {
         this.error$.set('Use at least 8 characters for the password.');
         return;
      }
      this.busy$.set(true);
      this.error$.set(null);
      try {
         await this.auth.resetPassword({ token: this.token, password, revokeTokens });
         await this.router.navigateByUrl('/');
         this.snackBar.open('Password saved. You are signed in.', undefined, { duration: 4000 });
         await this.accountDialogs.afterSignIn();
      } catch (err) {
         this.error$.set(messageOf(err, 'Could not save the password. Please try again.'));
      } finally {
         this.busy$.set(false);
      }
   }

   protected home(): void {
      void this.router.navigateByUrl('/');
   }

   /** Back to the app with the sign-in dialog open, where a new link can be asked for. */
   protected async askAgain(): Promise<void> {
      await this.router.navigateByUrl('/');
      await this.accountDialogs.openAuth();
   }
}

/** The link's token, taken out of the address bar so it does not stay in the history. */
function takeToken(): string {
   const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
   if (token) history.replaceState(history.state, '', location.pathname);
   return token;
}

function messageOf(err: unknown, fallback: string): string {
   const message = (err as { error?: { message?: string | string[] } })?.error?.message;
   return Array.isArray(message) ? message.join(' ') : (message ?? fallback);
}
