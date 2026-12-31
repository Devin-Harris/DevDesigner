import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { MatTooltipModule } from '@angular/material/tooltip';
import type { ValidationIssue } from '@devdesigner/shared';
import { IconComponent } from '../../../../../../shared/ui/components/icon/icon.component';
import { PopoverTriggerDirective } from '../../../../../../shared/ui/directives/popover-trigger.directive';

/** The status bar's count of schema problems; its menu lists them and jumps to each. */
@Component({
   selector: 'dd-schema-check',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [MatTooltipModule, IconComponent, PopoverTriggerDirective],
   templateUrl: './schema-check.component.html',
   styleUrl: './schema-check.component.scss',
})
export class SchemaCheckComponent {
   readonly issues$ = input.required<readonly ValidationIssue[]>({ alias: 'issues' });
   readonly reveal = output<ValidationIssue>();

   protected readonly label$ = computed(() => {
      const n = this.issues$().length;
      return `${n} schema ${n === 1 ? 'problem' : 'problems'}`;
   });
   protected readonly hasErrors$ = computed(() => this.issues$().some((i) => i.severity === 'error'));
}
