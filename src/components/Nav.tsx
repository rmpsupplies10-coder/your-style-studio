import { Link, useNavigate } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";

export function Nav() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    navigate({ to: "/" });
  };

  return (
    <header className="sticky top-0 z-50 backdrop-blur-xl bg-background/70 border-b border-border/50">
      <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
        <Link to="/" className="font-display text-2xl tracking-tight">
          ATELIER<span className="text-primary">.AI</span>
        </Link>
        <nav className="flex items-center gap-2">
          {user && !user.is_anonymous ? (
            <>
              <Link to="/studio">
                <Button variant="ghost" size="sm">Studio</Button>
              </Link>
              <Link to="/admin">
                <Button variant="ghost" size="sm">Admin</Button>
              </Link>
              <Button variant="ghost" size="sm" onClick={handleSignOut}>Sign out</Button>
            </>
          ) : (
            <Link to="/auth">
              <Button variant="default" size="sm">Sign in</Button>
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}
