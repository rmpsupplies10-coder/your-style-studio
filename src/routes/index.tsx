import { createFileRoute, Link } from "@tanstack/react-router";
import { Nav } from "@/components/Nav";
import { Button } from "@/components/ui/button";
import heroImg from "@/assets/hero.jpg";

export const Route = createFileRoute("/")({ component: Index });

function Index() {
  return (
    <div className="min-h-screen">
      <Nav />

      {/* Hero */}
      <section className="relative overflow-hidden grain">
        <div className="absolute inset-0">
          <img
            src={heroImg}
            alt=""
            className="w-full h-full object-cover opacity-40"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-background/40 via-background/60 to-background" />
        </div>
        <div className="relative max-w-7xl mx-auto px-6 pt-32 pb-40 md:pt-48 md:pb-56">
          <div className="max-w-3xl">
            <p className="text-xs uppercase tracking-[0.3em] text-primary mb-6">AI Virtual Try-On</p>
            <h1 className="font-display text-balance text-6xl md:text-8xl leading-[0.95] mb-8">
              Wear anything,<br />
              <span className="italic text-primary">instantly.</span>
            </h1>
            <p className="text-lg md:text-xl text-muted-foreground max-w-xl mb-10 leading-relaxed">
              Upload a selfie and a full-body photo. Pick a piece. See yourself wearing it — photorealistic, in seconds.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link to="/auth">
                <Button size="lg" className="h-12 px-8 text-base">Start trying on</Button>
              </Link>
              <a href="#how" className="inline-flex items-center justify-center h-12 px-8 text-base text-foreground/80 hover:text-foreground">
                How it works →
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="max-w-7xl mx-auto px-6 py-32">
        <p className="text-xs uppercase tracking-[0.3em] text-primary mb-4">The Process</p>
        <h2 className="font-display text-5xl md:text-6xl mb-20 max-w-2xl">Three steps to a new look.</h2>
        <div className="grid md:grid-cols-3 gap-12">
          {[
            { n: "01", t: "Capture", d: "Upload one selfie and one full-body photo. Stored privately to your account." },
            { n: "02", t: "Choose", d: "Browse our curated catalogue or upload any garment image you find online." },
            { n: "03", t: "Generate", d: "Our AI composites a photorealistic image of you in the selected piece." },
          ].map((s) => (
            <div key={s.n} className="border-t border-border pt-6">
              <div className="font-display text-primary text-lg mb-4">{s.n}</div>
              <h3 className="font-display text-3xl mb-3">{s.t}</h3>
              <p className="text-muted-foreground leading-relaxed">{s.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="border-t border-border">
        <div className="max-w-7xl mx-auto px-6 py-32 text-center">
          <h2 className="font-display text-5xl md:text-7xl mb-8 text-balance">
            Your fitting room, <span className="italic text-primary">reimagined.</span>
          </h2>
          <Link to="/auth">
            <Button size="lg" className="h-12 px-10 text-base">Create your account</Button>
          </Link>
        </div>
      </section>

      <footer className="border-t border-border">
        <div className="max-w-7xl mx-auto px-6 py-8 text-xs text-muted-foreground flex justify-between">
          <span>© Atelier.AI</span>
          <span>Powered by AI image generation</span>
        </div>
      </footer>
    </div>
  );
}
