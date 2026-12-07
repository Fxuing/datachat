import { BookOpen } from "lucide-react";
import { Link } from "react-router-dom";
import { getVisibleArticles, getVisibleCategories } from "../../lib/guide";
import { cn } from "../../lib/utils";
import { GUIDE_ICONS } from "./GuideIcons";

export interface GuideSidebarProps {
  isAdmin: boolean;
  activeSlug?: string;
  onNavigate?: () => void;
}

export function GuideSidebar({ isAdmin, activeSlug, onNavigate }: GuideSidebarProps) {
  const categories = getVisibleCategories(isAdmin);
  const articles = getVisibleArticles(isAdmin);

  return (
    <nav aria-label="帮助中心导航" className="space-y-4">
      <div>
        <Link
          to="/guide"
          onClick={onNavigate}
          aria-current={!activeSlug ? "page" : undefined}
          className={cn(
            "flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors",
            !activeSlug
              ? "bg-brandsoft text-brandtext"
              : "text-inksoft hover:bg-subtle hover:text-ink",
          )}
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>帮助中心首页</span>
        </Link>
      </div>

      {categories.map((category) => {
        const groupArticles = articles.filter((item) => item.categoryId === category.id);
        if (groupArticles.length === 0) return null;
        return (
          <div key={category.id} className="space-y-1">
            <p className="section-label px-2.5 pb-1">{category.title}</p>
            <div className="space-y-0.5">
              {groupArticles.map((article) => {
                const Icon = GUIDE_ICONS[article.icon];
                const active = activeSlug === article.slug;
                return (
                  <Link
                    key={article.slug}
                    to={`/guide/${article.slug}`}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
                      active
                        ? "bg-brandsoft font-medium text-brandtext"
                        : "text-inksoft hover:bg-subtle hover:text-ink",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{article.title}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );
}
