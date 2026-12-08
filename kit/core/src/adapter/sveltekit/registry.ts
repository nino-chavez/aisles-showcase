import type { Component } from 'svelte';
import type { Zone } from '../../contracts/page-manifest.js';

export interface ResolvePropsContext {
  zone: string;
  productOrderingAllowed: boolean;
  productOrder?: Zone['productOrder'];
}

export type ResolveProps = (
  commerceFields: Readonly<Record<string, string>>,
  context?: Readonly<ResolvePropsContext>,
) => Record<string, unknown>;

export interface RegisteredComponent {
  component: Component<any>;
  resolveProps: ResolveProps;
}

export interface ComponentRegistry {
  registerComponent(
    id: string,
    component: Component<any>,
    resolveProps: ResolveProps,
  ): void;
  get(id: string): RegisteredComponent | undefined;
}

export function createComponentRegistry(): ComponentRegistry {
  const components = new Map<string, RegisteredComponent>();

  return {
    registerComponent(id, component, resolveProps) {
      components.set(id, { component, resolveProps });
    },
    get(id) {
      return components.get(id);
    },
  };
}
