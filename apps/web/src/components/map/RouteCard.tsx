/** The Map's route card (RouteCardView) in the app: friends from this browser's list, names that open the student's record. */
import type { ComponentProps } from 'react';
import { RouteCardView } from './RouteCardView';
import { APP_ROUTE_HOST } from './RoutePerson';
import { RouteHostContext } from './routeHost';

export { reasonAbout } from './RouteCardView';

export function RouteCard(props: ComponentProps<typeof RouteCardView>) {
  return (
    <RouteHostContext value={APP_ROUTE_HOST}>
      <RouteCardView {...props} />
    </RouteHostContext>
  );
}
