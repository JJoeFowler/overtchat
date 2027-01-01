import { Drawer } from "expo-router/drawer";
import { useTranslation } from "react-i18next";
import { getFocusedRouteNameFromRoute } from "expo-router/react-navigation";
import { AppDrawer } from "@/components/drawer/AppDrawer";
import { SidebarButton } from "@/components/drawer/SidebarButton";
import { useWideLayout } from "@/lib/layout";
import { useTabletSidebarPinned } from "@/lib/sidebarPref";
import { useTheme } from "@/lib/theme";
import { useWindowControlsInset } from "@/lib/windowControls";

export { RouteErrorBoundary as ErrorBoundary } from "@/components/RouteErrorBoundary";

const SIDEBAR_WIDTH = 300;

/**
 * The frame of the app's main screens: the chat, an agent's conversation and
 * the agents' own pages, with the drawer beside or over them.
 *
 * On a wide screen the drawer is a permanent sidebar, unless the person has
 * hidden it. Elsewhere it slides in from the left, by the button in the header
 * or a swipe that starts within 32 points of the edge. An iPad draws its window
 * buttons over the top left corner, so the header's own button moves aside for
 * them, unless the sidebar stands there.
 *
 * The chat's header differs from the others, because it has two buttons on the
 * right and chips in the place of a title. By default the header keeps room for
 * one button and centers the title on iPhones, which would push the chips under
 * the buttons. So its title stands on the left and may shrink, and the right
 * side takes the room that its buttons need.
 */
export default function DrawerLayout() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const wide = useWideLayout();
  const tabletSidebarPinned = useTabletSidebarPinned();
  // Beside the content on a wide screen, unless the user has hidden it.
  const sidebarPinned = wide && tabletSidebarPinned;
  // An iPad's window controls cover the window's top-left corner. That is
  // the header's button unless the sidebar stands there instead.
  const windowControls = useWindowControlsInset();
  const headerInset = Math.max(
    0,
    windowControls.left - (sidebarPinned ? SIDEBAR_WIDTH : 0),
  );
  return (
    <Drawer
      screenOptions={{
        drawerType: sidebarPinned ? "permanent" : "front",
        swipeEdgeWidth: sidebarPinned ? 0 : 32,
        drawerStyle: { backgroundColor: colors.card, width: SIDEBAR_WIDTH },
        overlayColor: sidebarPinned ? "transparent" : "rgba(0,0,0,0.4)",
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
        headerShadowVisible: false,
        // The library's own labels for these two are English only.
        overlayAccessibilityLabel: t("sidebar.mobile.closeMenu"),
        headerLeft: ({ tintColor }) => <SidebarButton tintColor={tintColor} />,
        headerLeftContainerStyle: { paddingLeft: headerInset },
      }}
      // Android Back returns to the screen the user came from, so leaving an
      // agent conversation lands on the list or chat that opened it.
      backBehavior="history"
      drawerContent={(props) => <AppDrawer {...props} pinned={sidebarPinned} />}
    >
      {/* The header keeps room for one button on the right and centers its
          title on iOS. This one has two buttons, and chips for a title. */}
      <Drawer.Screen
        name="chat"
        options={{
          headerTitleAlign: "left",
          headerTitleContainerStyle: { flexShrink: 1 },
          headerRightContainerStyle: { flexBasis: "auto" },
        }}
      />
      {/* A conversation is a destination like a chat: the menu button opens
          the drawer. The Agents stack below holds the new-session home,
          history and folders. */}
      <Drawer.Screen
        name="agent/[id]"
        options={{ title: "", headerTitleAlign: "left" }}
      />
      <Drawer.Screen
        name="agents"
        options={({ route }) => ({
          headerShown: false,
          // Deeper agent screens keep their native Back gesture. The menu
          // button still opens the drawer from a conversation.
          swipeEnabled: (getFocusedRouteNameFromRoute(route) ?? "index") === "index",
        })}
      />
    </Drawer>
  );
}
