type WidgetProvider = () => Promise<unknown>;

function widgetProviders() {
  const registry = new Map<string, WidgetProvider[]>();
  const provide = (uuid: string, provider: WidgetProvider): (() => void) => {
    registry.set(uuid, [...(registry.get(uuid) ?? []), provider]);
    return () => {
      const rest = (registry.get(uuid) ?? []).filter((p) => p !== provider);
      if (rest.length) registry.set(uuid, rest);
      else registry.delete(uuid);
    };
  };
  const ask = (uuid: string): Promise<unknown> | undefined =>
    registry.get(uuid)?.at(-1)?.();
  return { provide, ask };
}

const rows = widgetProviders();
const contexts = widgetProviders();

export const provideWidgetRows = rows.provide;
export const widgetRows = rows.ask;
export const provideWidgetContext = contexts.provide;
export const widgetContext = contexts.ask;
