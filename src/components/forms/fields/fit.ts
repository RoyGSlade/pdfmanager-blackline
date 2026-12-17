import type { FormFieldInfo } from '../../../types';
import { fitAcrossBoxes, DEFAULT_FIT_SIZE, type FitResult } from '../../../engine/forms/autoFit';

/** The box's own text size (0 = auto), as found at inspection. */
export function ownTextSize(field: FormFieldInfo, textSizes: Record<string, number> | undefined) {
  return textSizes?.[field.name] ?? 0;
}

/**
 * The size the export will draw this answer at: the smallest that fits every
 * one of the field's boxes, never above the box's own size.
 */
export function fieldFit(
  field: FormFieldInfo, value: string, textSizes: Record<string, number> | undefined,
): FitResult & { maxSize: number } {
  const maxSize = ownTextSize(field, textSizes);
  const boxes = (field.widgets ?? [])
    .filter(widget => widget.rect.width > 0 && widget.rect.height > 0)
    .map(widget => ({ width: widget.rect.width, height: widget.rect.height, maxSize }));
  if (!boxes.length) {
    const size = maxSize > 0 ? maxSize : DEFAULT_FIT_SIZE;
    return { size, overflow: false, maxSize: size };
  }
  return fitAcrossBoxes(value, boxes, { multiline: field.multiline });
}
