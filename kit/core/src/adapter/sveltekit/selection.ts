import { zoneCapabilitiesFor } from '../../compile/policy.js';
import { resolvedZoneTestAssignment } from '../../pointer/segment.js';
import type { AislesContext } from './context.js';
import { PropBindingSchema, type CopyVariantId, type Zone } from '../../contracts/page-manifest.js';
import type { CopyVariant } from '../../contracts/copy-variant-and-approved-asset.js';
import type { RegisteredComponent } from './registry.js';
import type { RenderFallbackReason, ZoneRenderFact } from './report.js';

export interface DefaultSelection {
  kind: 'default';
  zoneId: string;
  fact: ZoneRenderFact;
}

export interface CandidateSelection {
  kind: 'candidate';
  zoneId: string;
  component: RegisteredComponent['component'];
  props: Record<string, unknown>;
  fact: ZoneRenderFact;
  /** What the report says if the component itself throws while rendering and today's markup is shown instead. */
  renderErrorFact: ZoneRenderFact;
}

export type ZoneSelection = DefaultSelection | CandidateSelection;

const schemaKeywords = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum']);
const schemaTypes = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

function isSupportedPropsSchema(schema: unknown): schema is Record<string, unknown> {
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return false;
  const record = schema as Record<string, unknown>;
  if (Object.keys(record).some((keyword) => !schemaKeywords.has(keyword))) return false;
  const type = record.type;
  if (type !== undefined && (typeof type !== 'string' || !schemaTypes.has(type))) return false;
  if (record.properties !== undefined) {
    if (typeof record.properties !== 'object' || record.properties === null || Array.isArray(record.properties)) return false;
    const properties = record.properties as Record<string, unknown>;
    if (Object.values(properties).some((property) => !isSupportedPropsSchema(property))) return false;
  }
  if (record.required !== undefined) {
    if (!Array.isArray(record.required) || record.required.some((key) => typeof key !== 'string')) return false;
  }
  if (record.additionalProperties !== undefined && record.additionalProperties !== false) return false;
  if (record.enum !== undefined && (!Array.isArray(record.enum) || record.enum.length === 0
    || record.enum.some((entry) => entry !== null && typeof entry === 'object'))) return false;
  if (record.items !== undefined) {
    if (typeof record.items !== 'object' || record.items === null || Array.isArray(record.items)) return false;
    if (!isSupportedPropsSchema(record.items)) return false;
  }
  return true;
}

// A bind key with dots names a path into a nested prop: `copy.eyebrow` sets `props.copy.eyebrow`. A path that
// collides with a plain value (both `copy` and `copy.eyebrow`) cannot be built and makes the candidate invalid.
function nestProps(flat: Record<string, unknown>): Record<string, unknown> | null {
  const nested: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    const path = key.split('.');
    if (path.some((part) => part.length === 0)) return null;
    let target = nested;
    for (const part of path.slice(0, -1)) {
      const existing = target[part];
      if (existing === undefined) target[part] = {};
      else if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) return null;
      target = target[part] as Record<string, unknown>;
    }
    const last = path[path.length - 1]!;
    if (last in target) return null;
    target[last] = value;
  }
  return nested;
}

/** Validates the closed JSON Schema subset used by component prop definitions. */
function matchesPropsSchema(schema: unknown, value: unknown): boolean {
  if (!isSupportedPropsSchema(schema)) return false;
  if (schema.type === 'object' && (typeof value !== 'object' || value === null || Array.isArray(value))) return false;
  if (schema.type === 'array' && !Array.isArray(value)) return false;
  if (schema.type === 'string' && typeof value !== 'string') return false;
  if (schema.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) return false;
  if (schema.type === 'integer' && (typeof value !== 'number' || !Number.isInteger(value))) return false;
  if (schema.type === 'boolean' && typeof value !== 'boolean') return false;
  if (schema.type === 'null' && value !== null) return false;
  if (schema.enum !== undefined && !(schema.enum as unknown[]).includes(value)) return false;
  if (schema.properties !== undefined && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const props = value as Record<string, unknown>;
    const properties = schema.properties as Record<string, unknown>;
    if (schema.additionalProperties === false && Object.keys(props).some((key) => !(key in properties))) return false;
    if (Object.entries(properties).some(([key, property]) => key in props && !matchesPropsSchema(property, props[key]))) return false;
  }
  const required = schema.required as string[] | undefined;
  if (required !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value)
    || required.some((key) => (value as Record<string, unknown>)[key] === undefined))) return false;
  if (schema.items !== undefined && Array.isArray(value)
    && value.some((item) => !matchesPropsSchema(schema.items, item))) return false;
  return true;
}

function idParts(id: string): { pageType: string; zoneId: string } | null {
  const parts = id.split('.');
  return parts.length === 2 && parts[0] && parts[1]
    ? { pageType: parts[0], zoneId: parts[1] }
    : null;
}

function defaultFact(context: AislesContext | undefined, pageType: string, zoneId: string): ZoneRenderFact {
  const zone = context?.manifest.pageTypes.find((entry) => entry.id === pageType)
    ?.zones.find((entry) => entry.id === zoneId);
  return {
    shown: zone?.default ?? 'none',
    copy: Object.fromEntries((zone?.copySlots ?? []).map((slot) => [slot.id, slot.default])),
    isDefault: true,
    renderFallback: null,
  };
}

function fallback(
  context: AislesContext,
  pageType: string,
  zoneId: string,
  reason: RenderFallbackReason,
): DefaultSelection {
  return {
    kind: 'default',
    zoneId,
    fact: { ...defaultFact(context, pageType, zoneId), renderFallback: reason },
  };
}

function unclearUsesDefault(context: AislesContext): boolean {
  if (context.decision.state !== 'unclear') return false;
  const state = context.brandConfig.intentStates.find((entry) => entry.id === 'unclear');
  return state?.unclearRowIsDefault !== false;
}

function reviewByIsPast(reviewBy: string, now: Date): boolean {
  return reviewBy < now.toISOString().slice(0, 10);
}

function validateVariant(
  context: AislesContext,
  variantId: CopyVariantId,
  pageType: string,
  zoneId: string,
  slotId?: string,
): { variant: CopyVariant } | { reason: RenderFallbackReason } {
  const variant = context.copyVariants.find((entry) => entry.id === variantId);
  if (!variant || variant.status !== 'approved' || variant.approval === null) {
    return { reason: 'variant_not_approved' };
  }
  if (reviewByIsPast(variant.approval.reviewBy, context.now())) {
    return { reason: 'variant_expired' };
  }
  const policies = new Map(context.brandConfig.policies.map((policy) => [policy.id, policy.revision]));
  if (variant.dependsOn.some((dependency) => policies.get(dependency.policy) !== dependency.revision)) {
    return { reason: 'policy_revised' };
  }
  if (variant.slot.pageType !== pageType || variant.slot.zoneId !== zoneId || (slotId && variant.slot.slotId !== slotId)) {
    return { reason: 'invalid_candidate' };
  }
  const barred = new Set(context.brandConfig.barredTags[context.decision.state ?? ''] ?? []);
  if (variant.tags.some((tag) => barred.has(tag))) return { reason: 'barred_tag' };
  return { variant };
}

function resolveContentRecord(
  context: AislesContext,
  value: unknown,
  pageType: string,
  zoneId: string,
): { value: unknown } | { reason: RenderFallbackReason } {
  if (typeof value === 'string') {
    const checked = validateVariant(context, value, pageType, zoneId);
    return 'reason' in checked ? checked : { value: checked.variant.text };
  }
  if (Array.isArray(value)) {
    const resolved = value.map((entry) => resolveContentRecord(context, entry, pageType, zoneId));
    const failed = resolved.find((entry): entry is { reason: RenderFallbackReason } => 'reason' in entry);
    return failed ?? { value: resolved.map((entry) => (entry as { value: unknown }).value) };
  }
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const resolved = resolveContentRecord(context, entry, pageType, zoneId);
      if ('reason' in resolved) return resolved;
      result[key] = resolved.value;
    }
    return { value: result };
  }
  return { value };
}

function resolveComputedCopy(
  context: AislesContext,
  copyId: string,
  pageType: string,
  zoneId: string,
): { value: string } | { reason: RenderFallbackReason } {
  const computation = context.manifest.computedCopy[copyId];
  if (!computation) return { reason: 'invalid_candidate' };
  const resolved: string[] = [];
  for (const part of computation.parts) {
    if ('approved' in part) {
      const checked = validateVariant(context, part.approved, pageType, zoneId);
      if ('reason' in checked) return checked;
      resolved.push(checked.variant.text);
    } else if ('catalog' in part) {
      if (context.copyContext.categoryTitle === undefined) return { reason: 'invalid_candidate' };
      resolved.push(context.copyContext.categoryTitle);
    } else {
      const fact = 'fact' in part ? part.fact : part.inflect.fact;
      const value = context.copyContext.facts[fact];
      if (!context.copyContext.declaredFacts.includes(fact) || value === undefined) return { reason: 'invalid_candidate' };
      if ('fact' in part) {
        resolved.push(String(value));
      } else {
        const variantId = value === 1 ? part.inflect.singular : part.inflect.plural;
        const checked = validateVariant(context, variantId, pageType, zoneId);
        if ('reason' in checked) return checked;
        resolved.push(checked.variant.text);
      }
    }
  }
  return { value: resolved.join('') };
}

function resolveCandidate(
  context: AislesContext,
  pageType: string,
  zoneId: string,
  manifestZone: Zone,
  candidateId: string,
): ZoneSelection {
  const tableZone = context.table?.rows[pageType]?.[context.decision.state ?? '']?.zones[zoneId];
  const candidate = context.manifest.candidates[candidateId];
  if (!tableZone || !candidate || !manifestZone.candidates.includes(candidateId) || !tableZone.offered.includes(candidateId)) {
    return fallback(context, pageType, zoneId, 'invalid_candidate');
  }
  const componentDefinition = context.manifest.components[candidate.component];
  const registered = componentDefinition ? context.registry.get(componentDefinition.component) : undefined;
  if (!componentDefinition || componentDefinition.accessibility === null || !registered) {
    return fallback(context, pageType, zoneId, 'invalid_candidate');
  }
  const barred = new Set(context.brandConfig.barredTags[context.decision.state ?? ''] ?? []);
  if (candidate.tags.some((tag) => barred.has(tag))) {
    return fallback(context, pageType, zoneId, 'barred_tag');
  }

  const props: Record<string, unknown> = {};
  const commerceFields: Record<string, string> = {};
  const shownCopy: Record<string, string> = {};

  for (const [prop, uncheckedBinding] of Object.entries(candidate.bind)) {
    const parsed = PropBindingSchema.safeParse(uncheckedBinding);
    if (!parsed.success) return fallback(context, pageType, zoneId, 'invalid_candidate');
    const binding = parsed.data;
    if ('contentRecord' in binding) {
      const record = context.manifest.contentRecords[binding.contentRecord];
      if (!record) return fallback(context, pageType, zoneId, 'invalid_candidate');
      const resolved = resolveContentRecord(context, record.props, pageType, zoneId);
      if ('reason' in resolved) return fallback(context, pageType, zoneId, resolved.reason);
      props[prop] = resolved.value;
    } else if ('computedCopy' in binding) {
      const resolved = resolveComputedCopy(context, binding.computedCopy, pageType, zoneId);
      if ('reason' in resolved) return fallback(context, pageType, zoneId, resolved.reason);
      props[prop] = resolved.value;
    } else if ('copyVariant' in binding) {
      const checked = validateVariant(context, binding.copyVariant, pageType, zoneId);
      if ('reason' in checked) return fallback(context, pageType, zoneId, checked.reason);
      props[prop] = checked.variant.text;
    } else if ('copySlot' in binding) {
      const slot = manifestZone.copySlots?.find((entry) => entry.id === binding.copySlot);
      if (!slot) return fallback(context, pageType, zoneId, 'invalid_candidate');
      const choice = tableZone.copy?.[slot.id];
      const variantId = choice?.show ?? slot.default;
      if (choice && !choice.offered.includes(variantId)) return fallback(context, pageType, zoneId, 'invalid_candidate');
      const checked = validateVariant(context, variantId, pageType, zoneId, slot.id);
      if ('reason' in checked) return fallback(context, pageType, zoneId, checked.reason);
      props[prop] = checked.variant.text;
      shownCopy[slot.id] = variantId;
    } else if ('commerceField' in binding) {
      if (!context.manifest.commerceFields.includes(binding.commerceField)) {
        return fallback(context, pageType, zoneId, 'invalid_candidate');
      }
      commerceFields[prop] = binding.commerceField;
    } else if ('approvedAsset' in binding) {
      const asset = context.approvedAssets.find((entry) => entry.id === binding.approvedAsset);
      if (!asset || asset.status !== 'approved' || asset.approval === null || reviewByIsPast(asset.approval.reviewBy, context.now())) {
        return fallback(context, pageType, zoneId, 'invalid_candidate');
      }
      if (asset.tags.some((tag) => barred.has(tag))) return fallback(context, pageType, zoneId, 'barred_tag');
      props[prop] = asset.url;
    } else if ('value' in binding) {
      props[prop] = binding.value;
    } else {
      return fallback(context, pageType, zoneId, 'invalid_candidate');
    }
  }

  if (Object.keys(commerceFields).length > 0) {
    try {
      const resolved = registered.resolveProps(commerceFields, { zone: `${pageType}.${zoneId}`, productOrder: manifestZone.productOrder, productOrderingAllowed: manifestZone.productOrder !== undefined && zoneCapabilitiesFor(context.brandConfig, pageType, manifestZone).includes('order_products') });
      if (Object.keys(commerceFields).some((prop) => !(prop in resolved))) {
        return fallback(context, pageType, zoneId, 'render_error');
      }
      Object.assign(props, resolved);
    } catch {
      return fallback(context, pageType, zoneId, 'render_error');
    }
  }

  const nestedProps = nestProps(props);
  if (nestedProps === null || !matchesPropsSchema(componentDefinition.props, nestedProps)) {
    return fallback(context, pageType, zoneId, 'invalid_candidate');
  }

  return {
    kind: 'candidate',
    zoneId,
    component: registered.component,
    props: nestedProps,
    fact: { shown: candidateId, copy: shownCopy, isDefault: false, renderFallback: null },
    renderErrorFact: fallback(context, pageType, zoneId, 'render_error').fact,
  };
}

export function selectZone(context: AislesContext | undefined, id: string): ZoneSelection {
  const parts = idParts(id);
  const pageType = parts?.pageType ?? '';
  const zoneId = parts?.zoneId ?? id;
  const fact = defaultFact(context, pageType, zoneId);

  if (!context || !parts) return { kind: 'default', zoneId, fact };
  const manifestPage = context.manifest.pageTypes.find((entry) => entry.id === pageType);
  const manifestZone = manifestPage?.zones.find((entry) => entry.id === zoneId);
  if (!manifestZone || context.pageType !== pageType) return { kind: 'default', zoneId, fact };
  if (context.decision.group !== 'kit' || context.pointer.program !== 'on') {
    return { kind: 'default', zoneId, fact };
  }
  if (context.pointer.zones[id] === 'off' || context.decision.state === null || unclearUsesDefault(context)) {
    return { kind: 'default', zoneId, fact };
  }
  if (context.table === null || context.pointer.tableVersion !== context.table.tableVersion) {
    return { kind: 'default', zoneId, fact };
  }
  const test = resolvedZoneTestAssignment({
    pointer: context.pointer,
    group: context.decision.group,
    state: context.decision.state,
    unclearAsDefault: false,
    pageType,
    table: context.table,
    arms: context.decision.arms,
  });
  if (test !== null && test.definition.zoneId === zoneId) {
    // A zone-test default is the host's existing markup. It never resolves table copy or product ordering.
    if (test.arm === 'default' || test.treatment === null) return { kind: 'default', zoneId, fact };
    // Candidate treatment comes from the immutable definition pinned by the pointer, never the ordinary table row.
    return resolveCandidate(context, pageType, zoneId, manifestZone, test.treatment);
  }
  const tableZone = context.table.rows[pageType]?.[context.decision.state]?.zones[zoneId];
  // A table with active product ordering still resolves the listing's commerce props. Otherwise a zone shows
  // its default only when the table keeps both the default candidate and every slot's default copy
  // (04 §8, wrapper rule). A default candidate with other approved copy renders through its registered component.
  const hasProductOrder = manifestZone.productOrder !== undefined
    && zoneCapabilitiesFor(context.brandConfig, pageType, manifestZone).includes('order_products')
    && Object.values(context.table.productOrder).some(states => states[context.decision.state!] !== undefined);
  const copyIsDefault = (manifestZone.copySlots ?? []).every((slot) => (tableZone?.copy?.[slot.id]?.show ?? slot.default) === slot.default);
  if (!tableZone || tableZone.show === 'none' || (tableZone.show === manifestZone.default && copyIsDefault && !hasProductOrder)) {
    return {
      kind: 'default',
      zoneId,
      fact: tableZone?.show === 'none' ? { ...fact, shown: 'none', copy: {} } : fact,
    };
  }

  return resolveCandidate(context, pageType, zoneId, manifestZone, tableZone.show);
}
