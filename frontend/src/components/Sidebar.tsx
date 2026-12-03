import React from 'react';
import {
  Activity,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Flame,
  Info,
  ListFilter,
  Map as MapIcon,
  Plane,
  Radio,
  Settings,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';

export type SystemSubTab = 'recording' | 'settings' | 'guide' | 'about';

export type TabId =
  | 'map'
  | 'top10'
  | 'flights'
  | 'emergency'
  | 'detail'
  | 'diagnostics'
  | 'recording'
  | 'settings'
  | 'guide'
  | 'about';

interface SidebarProps {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  systemMenuOpen: boolean;
  onToggleSystemMenu: () => void;
  activeCount: number;
  emergencyCount: number;
  isRecording: boolean;
  recordedCount: number;
}

interface NavItem {
  id: TabId;
  label: string;
  Icon: LucideIcon;
  badge?: string | number;
  badgeAlert?: boolean;
}

const SYSTEM_CHILDREN: Array<{ id: SystemSubTab; label: string; Icon: LucideIcon }> = [
  { id: 'recording', label: 'Recording', Icon: CircleDot },
  { id: 'settings', label: 'Settings', Icon: SlidersHorizontal },
  { id: 'guide', label: 'Guide', Icon: BookOpen },
  { id: 'about', label: 'About & Attribution', Icon: Info },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  collapsed,
  onToggleCollapse,
  systemMenuOpen,
  onToggleSystemMenu,
  activeCount,
  emergencyCount,
  isRecording,
  recordedCount,
}) => {
  const isSystemActive =
    activeTab === 'recording' || activeTab === 'settings' || activeTab === 'guide' || activeTab === 'about';

  const items: NavItem[] = [
    { id: 'map', label: 'Live Map', Icon: MapIcon },
    { id: 'top10', label: 'Top 10 Risk', Icon: Flame },
    {
      id: 'flights',
      label: 'Active Flights',
      Icon: ListFilter,
      badge: activeCount > 0 ? activeCount : undefined,
    },
    {
      id: 'emergency',
      label: 'Emergency Squawks',
      Icon: Radio,
      badge: emergencyCount > 0 ? emergencyCount : undefined,
      badgeAlert: emergencyCount > 0,
    },
    { id: 'detail', label: 'Flight Detail', Icon: Plane },
    { id: 'diagnostics', label: 'Diagnostics', Icon: Activity },
  ];

  const handleSystemClick = () => {
    onToggleSystemMenu();
    if (!isSystemActive) {
      onSelectTab('settings');
    }
  };

  return (
    <aside
      className={`sg-sidebar ${collapsed ? 'sg-sidebar--collapsed' : 'sg-sidebar--expanded'}`}
      aria-label="Primary navigation"
    >
      <div className="sg-sidebar-top">
        {!collapsed && <span className="sg-sidebar-heading">NAVIGATION</span>}
        <button
          type="button"
          className="sg-collapse-btn"
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronRight size={18} strokeWidth={1.75} /> : <ChevronLeft size={18} strokeWidth={1.75} />}
        </button>
      </div>

      <nav className="sg-nav-list" role="tablist" aria-orientation="vertical">
        {items.map(({ id, label, Icon, badge, badgeAlert }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={label}
              title={collapsed ? label : undefined}
              className={`sg-nav-item ${active ? 'sg-nav-item--active' : ''}`}
              onClick={() => onSelectTab(id)}
            >
              <span className="sg-nav-icon-wrap">
                <Icon size={20} strokeWidth={1.75} className="sg-nav-icon" />
                {collapsed && badge !== undefined && (
                  <span className={`sg-nav-dot ${badgeAlert ? 'sg-nav-dot--alert' : ''}`} />
                )}
              </span>

              {!collapsed && (
                <>
                  <span className="sg-nav-label">{label}</span>
                  {badge !== undefined && (
                    <span className={`sg-nav-badge ${badgeAlert ? 'sg-nav-badge--alert' : ''}`}>
                      {badge}
                    </span>
                  )}
                </>
              )}

              {collapsed && (
                <span className="sg-tooltip" role="tooltip">
                  {label}
                  {badge !== undefined ? ` (${badge})` : ''}
                </span>
              )}
            </button>
          );
        })}

        <div className="sg-nav-group">
          <button
            type="button"
            role="tab"
            aria-selected={isSystemActive}
            aria-expanded={systemMenuOpen}
            aria-label="System"
            title={collapsed ? 'System (Recording, Settings, About & Attribution)' : undefined}
            className={`sg-nav-item ${isSystemActive ? 'sg-nav-item--active' : ''}`}
            onClick={handleSystemClick}
          >
            <span className="sg-nav-icon-wrap">
              <Settings size={20} strokeWidth={1.75} className="sg-nav-icon" />
              {collapsed && isRecording && <span className="sg-nav-dot sg-nav-dot--alert" />}
            </span>

            {!collapsed && (
              <>
                <span className="sg-nav-label">System</span>
                {isRecording && <span className="sg-nav-badge sg-nav-badge--alert">REC</span>}
                {systemMenuOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </>
            )}

            {collapsed && (
              <span className="sg-tooltip" role="tooltip">
                System
              </span>
            )}
          </button>

          {!collapsed && systemMenuOpen && (
            <div className="sg-nav-sublist" role="group" aria-label="System submenu">
              {SYSTEM_CHILDREN.map(({ id, label, Icon }) => {
                const subActive = activeTab === id;
                const badge =
                  id === 'recording'
                    ? isRecording
                      ? 'REC'
                      : recordedCount > 0
                        ? recordedCount
                        : undefined
                    : undefined;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={subActive}
                    className={`sg-nav-subitem ${subActive ? 'sg-nav-subitem--active' : ''}`}
                    onClick={() => onSelectTab(id)}
                  >
                    <Icon size={16} strokeWidth={1.75} />
                    <span className="sg-nav-label">{label}</span>
                    {badge !== undefined && (
                      <span className={`sg-nav-badge ${isRecording ? 'sg-nav-badge--alert' : ''}`}>
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </nav>
    </aside>
  );
};
