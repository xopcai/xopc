import {
  A2UI_PROTOCOL_V09,
  A2UI_PROTOCOL_V1,
  A2UI_V09_BASIC_CATALOG_ID,
  A2UI_V1_BASIC_CATALOG_ID,
  UI_SURFACE_MAX_COMPONENTS,
  type A2uiProtocolVersion,
  type A2uiServerMessage,
  type A2uiV09ServerMessage,
  type A2uiV1ServerMessage,
} from '@xopcai/gateway-contract';

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

function isPlainObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rewriteCatalogIdToV09(catalogId: string): string {
  return catalogId === A2UI_V1_BASIC_CATALOG_ID ? A2UI_V09_BASIC_CATALOG_ID : catalogId;
}

function rewriteCatalogIdToV1(catalogId: string): string {
  return catalogId === A2UI_V09_BASIC_CATALOG_ID ? A2UI_V1_BASIC_CATALOG_ID : catalogId;
}

/**
 * Recursively clones a JSON value while converting v1.0 data binding objects
 * (`{ '@path': string }`) into v0.9 `{ path: string }` bindings.
 */
function convertBindingsToV09(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(convertBindingsToV09);
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === '@path' && typeof value['@path'] === 'string') {
    return { path: value['@path'] };
  }

  const next: JsonObject = {};
  for (const key of keys) {
    const child = value[key];
    if (key === '@path' && typeof child === 'string' && !Object.hasOwn(value, 'path')) {
      next.path = child;
    } else {
      next[key] = convertBindingsToV09(child);
    }
  }
  return next;
}

/**
 * Recursively clones a JSON value while converting v0.9 data binding objects
 * (`{ path: string }`) into v1.0 `{ '@path': string }` bindings.
 */
function convertBindingsToV1(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(convertBindingsToV1);
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === 'path' && typeof value.path === 'string') {
    return { '@path': value.path };
  }

  const next: JsonObject = {};
  for (const key of keys) {
    next[key] = convertBindingsToV1(value[key]);
  }
  return next;
}

function cloneJsonValue<T extends JsonValue>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(cloneJsonValue) as T;
  }
  if (isPlainObject(value)) {
    const next: JsonObject = {};
    for (const [key, entry] of Object.entries(value)) {
      next[key] = cloneJsonValue(entry);
    }
    return next as T;
  }
  return value;
}

/**
 * Projects a single A2UI v1.0 component record into its v0.9 representation:
 * - Converts `{ '@path': string }` data bindings into `{ path: string }` recursively.
 * - Maps Markdown heading `Text` (`variant: 'body'` with `#### ` / `##### ` prefix)
 *   to v0.9 `variant: 'h4'` / `'h5'` with the Markdown prefix stripped.
 */
function projectComponentToV09(component: JsonObject): JsonObject {
  const projected = convertBindingsToV09(component) as JsonObject;
  if (
    projected.component === 'Text'
    && projected.variant === 'body'
    && typeof projected.text === 'string'
  ) {
    if (projected.text.startsWith('##### ')) {
      projected.variant = 'h5';
      projected.text = projected.text.slice('##### '.length);
    } else if (projected.text.startsWith('#### ')) {
      projected.variant = 'h4';
      projected.text = projected.text.slice('#### '.length);
    }
  }
  return projected;
}

function projectComponentsToV09(components: readonly JsonObject[]): JsonObject[] {
  const projected = components.map(projectComponentToV09);
  const ids = new Set(projected.map(component => component.id));
  for (const component of projected.slice()) {
    if (component.component === 'ChoicePicker' || component.component === 'MultipleChoice') {
      const multiple = component.variant === 'multiple' || component.variant === 'multipleSelection'
        || component.multiple === true
        || (typeof component.maxAllowedSelections === 'number' && component.maxAllowedSelections > 1)
        || (component.component === 'MultipleChoice' && component.maxAllowedSelections !== 1
          && component.variant !== 'single' && component.variant !== 'mutuallyExclusive');
      component.component = 'ChoicePicker';
      component.variant = multiple ? 'multipleSelection' : 'mutuallyExclusive';
      component.value ??= component.selections ?? [];
      if (typeof component.value === 'string') component.value = component.value ? [component.value] : [];
      delete component.selections;
      delete component.multiple;
      delete component.maxAllowedSelections;
    } else if (component.component === 'Button') {
      const label = component.label ?? component.text;
      if (typeof component.child !== 'string' && typeof component.id === 'string'
        && (typeof label === 'string' || isPlainObject(label)) && projected.length < UI_SURFACE_MAX_COMPONENTS) {
        const labelId = `${component.id.slice(0, 106)}:button-label`;
        let childId = labelId;
        for (let suffix = 1; ids.has(childId); suffix += 1) childId = `${labelId}-${suffix}`;
        ids.add(childId);
        component.child = childId;
        projected.push({ id: childId, component: 'Text', text: label });
      }
      delete component.label;
      delete component.text;
      if (component.variant === 'secondary') component.variant = 'default';
    } else if (component.component === 'TextField') {
      delete component.placeholder;
    } else if (component.component === 'XopcKeyValue' && Array.isArray(component.items)) {
      const staticItems = component.items.filter(isPlainObject);
      const needed = staticItems.length;
      if (needed > 0 && typeof component.id === 'string' && projected.length + needed <= UI_SURFACE_MAX_COMPONENTS) {
        const childIds: string[] = [];
        for (let idx = 0; idx < staticItems.length; idx += 1) {
          const item = staticItems[idx]!;
          const label = typeof item.label === 'string' ? item.label : typeof item.key === 'string' ? item.key : '';
          const value = typeof item.value === 'string' || typeof item.value === 'number' ? String(item.value) : '';
          if (!label && !value) continue;
          let childId = `${component.id.slice(0, 100)}:kv-${idx}`;
          for (let suffix = 1; ids.has(childId); suffix += 1) childId = `${component.id.slice(0, 96)}:kv-${idx}-${suffix}`;
          ids.add(childId);
          childIds.push(childId);
          projected.push({
            id: childId,
            component: 'Text',
            variant: 'caption',
            text: label && value ? `${label}: ${value}` : label || value,
          });
        }
        if (childIds.length > 0) {
          component.component = 'Column';
          component.children = childIds;
          delete component.items;
          delete component.layout;
          delete component.variant;
        }
      }
    } else if (component.component === 'XopcStepList' && Array.isArray(component.steps)) {
      const staticSteps = component.steps;
      if (staticSteps.length > 0 && typeof component.id === 'string' && projected.length + staticSteps.length <= UI_SURFACE_MAX_COMPONENTS) {
        const childIds: string[] = [];
        for (let idx = 0; idx < staticSteps.length; idx += 1) {
          const rawStep = staticSteps[idx];
          const label = typeof rawStep === 'string'
            ? rawStep
            : isPlainObject(rawStep) && typeof rawStep.label === 'string'
              ? rawStep.label
              : '';
          const status = isPlainObject(rawStep) && typeof rawStep.status === 'string' ? rawStep.status : '';
          if (!label) continue;
          let childId = `${component.id.slice(0, 100)}:step-${idx}`;
          for (let suffix = 1; ids.has(childId); suffix += 1) childId = `${component.id.slice(0, 96)}:step-${idx}-${suffix}`;
          ids.add(childId);
          childIds.push(childId);
          projected.push({
            id: childId,
            component: 'Text',
            variant: 'caption',
            text: status ? `${idx + 1}. ${label} — ${status}` : `${idx + 1}. ${label}`,
          });
        }
        if (childIds.length > 0) {
          component.component = 'Column';
          component.children = childIds;
          delete component.steps;
        }
      }
    }
  }
  return projected;
}

function projectInitialDataModelToV09(dataModel: JsonObject, components: readonly JsonObject[]): JsonObject {
  const projected = cloneJsonValue(dataModel);
  for (const component of components) {
    if (component.component !== 'ChoicePicker' || !isPlainObject(component.value)) continue;
    const path = component.value.path;
    if (typeof path !== 'string' || !path.startsWith('/')) continue;
    const segments = path.slice(1).split('/').map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
    const key = segments.pop() ?? '';
    let parent: JsonValue | undefined = projected;
    for (const segment of segments) {
      parent = isPlainObject(parent) && Object.hasOwn(parent, segment) ? parent[segment] : undefined;
    }
    if (isPlainObject(parent) && Object.hasOwn(parent, key) && typeof parent[key] === 'string') {
      parent[key] = parent[key] ? [parent[key]] : [];
    }
  }
  return projected;
}

function projectComponentToV1(component: JsonObject): JsonObject {
  const projected = convertBindingsToV1(component) as JsonObject;
  if (projected.component === 'Text' && typeof projected.text === 'string') {
    if (projected.variant === 'h5') {
      projected.variant = 'body';
      projected.text = `##### ${projected.text}`;
    } else if (projected.variant === 'h4') {
      projected.variant = 'body';
      projected.text = `#### ${projected.text}`;
    }
  }
  return projected;
}

/**
 * Projects an array of A2UI v1.0 server messages into the equivalent v0.9 sequence.
 *
 * - Expands a v1.0 `createSurface` containing inline `components` and/or `dataModel`
 *   into `[createSurface, updateComponents?, updateDataModel?]`.
 * - Rewrites the v1.0 basic catalog URI to the v0.9 basic catalog URI.
 * - Recursively converts `{ '@path': string }` bindings to `{ path: string }`.
 * - Maps v1.0 Markdown heading `Text` (`#### ` / `##### `) to v0.9 `h4` / `h5`.
 */
export function projectA2uiV1MessagesToV09(messagesV1: readonly A2uiV1ServerMessage[]): A2uiV09ServerMessage[] {
  const projected: A2uiV09ServerMessage[] = [];

  for (const message of messagesV1) {
    if ('createSurface' in message) {
      const { surfaceId, catalogId, components, dataModel } = message.createSurface;
      const projectedComponents = components && projectComponentsToV09(components);
      projected.push({
        version: A2UI_PROTOCOL_V09,
        createSurface: {
          surfaceId,
          catalogId: rewriteCatalogIdToV09(catalogId),
        },
      });
      if (projectedComponents !== undefined) {
        projected.push({
          version: A2UI_PROTOCOL_V09,
          updateComponents: {
            surfaceId,
            components: projectedComponents,
          },
        });
      }
      if (dataModel !== undefined) {
        projected.push({
          version: A2UI_PROTOCOL_V09,
          updateDataModel: {
            surfaceId,
            path: '/',
            value: projectInitialDataModelToV09(dataModel, projectedComponents ?? []),
          },
        });
      }
      continue;
    }

    if ('updateComponents' in message) {
      projected.push({
        version: A2UI_PROTOCOL_V09,
        updateComponents: {
          surfaceId: message.updateComponents.surfaceId,
          components: projectComponentsToV09(message.updateComponents.components),
        },
      });
      continue;
    }

    if ('updateDataModel' in message) {
      projected.push({
        version: A2UI_PROTOCOL_V09,
        updateDataModel: {
          surfaceId: message.updateDataModel.surfaceId,
          path: message.updateDataModel.path,
          value: cloneJsonValue(message.updateDataModel.value as JsonValue),
        },
      });
      continue;
    }

    projected.push({
      version: A2UI_PROTOCOL_V09,
      deleteSurface: {
        surfaceId: message.deleteSurface.surfaceId,
      },
    });
  }

  return projected;
}

/**
 * Aligns A2UI server response messages (primarily `updateDataModel` patches)
 * to the requesting client's protocol version (`1.0` or `v0.9`).
 */
export function projectA2uiDataPatchVersion(
  messages: readonly A2uiServerMessage[],
  targetVersion: A2uiProtocolVersion,
): A2uiServerMessage[] {
  const result: A2uiServerMessage[] = [];

  for (const message of messages) {
    if (targetVersion === A2UI_PROTOCOL_V09) {
      if (message.version === A2UI_PROTOCOL_V09) {
        result.push(cloneServerMessage(message));
      } else {
        result.push(...projectA2uiV1MessagesToV09([message]));
      }
      continue;
    }

    if (message.version === A2UI_PROTOCOL_V1) {
      result.push(cloneServerMessage(message));
      continue;
    }

    if ('updateDataModel' in message) {
      result.push({
        version: A2UI_PROTOCOL_V1,
        updateDataModel: {
          surfaceId: message.updateDataModel.surfaceId,
          path: message.updateDataModel.path,
          value: cloneJsonValue(message.updateDataModel.value as JsonValue),
        },
      });
      continue;
    }

    if ('createSurface' in message) {
      result.push({
        version: A2UI_PROTOCOL_V1,
        createSurface: {
          surfaceId: message.createSurface.surfaceId,
          catalogId: rewriteCatalogIdToV1(message.createSurface.catalogId),
        },
      });
      continue;
    }

    if ('updateComponents' in message) {
      result.push({
        version: A2UI_PROTOCOL_V1,
        updateComponents: {
          surfaceId: message.updateComponents.surfaceId,
          components: message.updateComponents.components.map(component =>
            projectComponentToV1(component as JsonObject),
          ),
        },
      });
      continue;
    }

    result.push({
      version: A2UI_PROTOCOL_V1,
      deleteSurface: {
        surfaceId: message.deleteSurface.surfaceId,
      },
    });
  }

  return result;
}

function cloneServerMessage<T extends A2uiServerMessage>(message: T): T {
  return cloneJsonValue(message as unknown as JsonValue) as unknown as T;
}
