import { useWelcomeIdeas } from '@/features/chat/welcome/use-welcome-ideas';
import type { WelcomeIdeaItem } from '@/features/chat/welcome/welcome-ideas';
import { WelcomeIdeasList } from '@/features/chat/welcome/welcome-ideas-list';

export function HomeStarterCapsules({
  language,
  hidden = false,
  onSelect,
  onStartConversation,
  onNavigate,
}: {
  language: 'zh' | 'en';
  hidden?: boolean;
  onSelect: (prompt: string) => void;
  onStartConversation?: (prompt: string) => void;
  onNavigate?: (path: string) => void;
}) {
  const { items, dismiss } = useWelcomeIdeas({
    enabled: !hidden,
    language,
    surface: 'home',
  });

  if (hidden || items.length === 0) return null;

  const handleSelect = (item: WelcomeIdeaItem) => {
    if (item.submitMode === 'navigate' && item.navigateTo) {
      if (onNavigate) {
        onNavigate(item.navigateTo);
      } else if (typeof window !== 'undefined') {
        window.location.hash = `#${item.navigateTo}`;
      }
      return;
    }
    if (item.submitMode === 'send' && onStartConversation) {
      onStartConversation(item.prompt);
      return;
    }
    onSelect(item.prompt);
  };

  return (
    <WelcomeIdeasList
      items={items}
      language={language}
      testAttr="home"
      className="mt-3"
      onSelect={handleSelect}
      onDismiss={dismiss}
    />
  );
}
