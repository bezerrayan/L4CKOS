import { useState } from "react";
import { X } from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../components/ui/dialog";
import "./ProductSizeGuide.css";

export type SizeGuideFit = "traditional" | "oversized";

type SizeGuideRow = {
  size: "P" | "M" | "G" | "GG";
  width: number;
  height: number;
  sleeveHeight: number;
  sleeve: number;
};

export const SIZE_GUIDE_MEASUREMENTS: Record<SizeGuideFit, readonly SizeGuideRow[]> = {
  traditional: [
    { size: "P", width: 47, height: 64, sleeveHeight: 21.5, sleeve: 16 },
    { size: "M", width: 49, height: 68, sleeveHeight: 22.5, sleeve: 16 },
    { size: "G", width: 53, height: 75, sleeveHeight: 23.5, sleeve: 18 },
    { size: "GG", width: 55, height: 76, sleeveHeight: 25, sleeve: 18 },
  ],
  oversized: [
    { size: "P", width: 52, height: 73, sleeveHeight: 22, sleeve: 20 },
    { size: "M", width: 53, height: 75, sleeveHeight: 23, sleeve: 21 },
    { size: "G", width: 56, height: 78, sleeveHeight: 24, sleeve: 22 },
    { size: "GG", width: 58, height: 80, sleeveHeight: 25, sleeve: 23 },
  ],
};

const FIT_LABELS: Record<SizeGuideFit, string> = {
  traditional: "Tradicional",
  oversized: "Oversized",
};

const SIZE_GUIDE_COPY =
  "Posicione uma camiseta sua sobre uma superfície plana e compare as medidas. As medidas podem variar em até 2 cm para mais ou para menos.";

export function productHasSizeGuide(name: string, category: string) {
  return /\b(?:camisas?|camisetas?|t-?shirts?|tees?)\b/i.test(`${name} ${category}`);
}

export function defaultSizeGuideFit(productName: string): SizeGuideFit {
  return /\boversized\b/i.test(productName) ? "oversized" : "traditional";
}

function displayMeasurement(value: number) {
  return String(value).replace(".", ",");
}

export default function ProductSizeGuide({
  productName,
  selectedSize,
}: {
  productName: string;
  selectedSize: string | null;
}) {
  const defaultFit = defaultSizeGuideFit(productName);
  const [open, setOpen] = useState(false);
  const [fit, setFit] = useState<SizeGuideFit>(defaultFit);
  const [visualSize, setVisualSize] = useState<string | null>(null);
  const measurements = SIZE_GUIDE_MEASUREMENTS[fit];
  const garmentImage =
    fit === "oversized"
      ? "/images/size-guide/oversized.webp"
      : "/images/size-guide/traditional.webp";

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setFit(defaultFit);
      setVisualSize(
        measurementsFor(defaultFit).some((row) => row.size === selectedSize) ? selectedSize : null,
      );
    }
    setOpen(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <button className="l4-size-guide-trigger" type="button">
          Guia de medidas
          <span aria-hidden="true">↗</span>
        </button>
      </DialogTrigger>

      <DialogContent
        className="l4-size-guide-dialog"
        showCloseButton={false}
      >
        <header className="l4-size-guide-header">
          <div className="l4-size-guide-heading">
            <span className="l4-size-guide-eyebrow">L4CKOS / FIT GUIDE</span>
            <DialogTitle className="l4-size-guide-title">GUIA DE MEDIDAS.</DialogTitle>
            <DialogDescription id="l4-size-guide-description" className="l4-size-guide-subtitle">
              Different fits. Same attitude.
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <button className="l4-size-guide-close" type="button" aria-label="Fechar guia de medidas">
              <X size={20} aria-hidden="true" />
            </button>
          </DialogClose>
        </header>

        <div className="l4-size-guide-fit-switch" role="group" aria-label="Modelagem da camiseta">
          {(["traditional", "oversized"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={fit === option}
              onClick={() => setFit(option)}
            >
              {FIT_LABELS[option]}
            </button>
          ))}
        </div>

        <div className="l4-size-guide-body">
          <section className="l4-size-guide-technical" aria-label="Ilustração técnica da camiseta">
            <div className="l4-size-guide-panel-label">DIAGRAMA TÉCNICO <span>· CM</span></div>
            <div
              className="l4-size-guide-illustration"
              role="img"
              aria-label={`Camiseta preta lisa de modelagem ${FIT_LABELS[fit]}, vista frontal, com textura e costuras; A indica largura, B altura, C a região da altura da manga e D a manga.`}
            >
              <img className="l4-size-guide-garment-image" src={garmentImage} alt="" aria-hidden="true" draggable={false} />
              <svg className="l4-size-guide-marker-overlay" viewBox="0 0 360 360" aria-hidden="true" focusable="false">
                <defs>
                  <marker id="size-guide-arrow" markerWidth="7" markerHeight="7" refX="3.5" refY="3.5" orient="auto-start-reverse">
                    <path d="M 0 0 L 7 3.5 L 0 7 z" fill="#f0445e" />
                  </marker>
                  <marker id="size-guide-callout" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                    <path d="M 0 0 L 7 3.5 L 0 7 z" fill="#f0445e" />
                  </marker>
                </defs>
                {fit === "traditional" ? (
                  <>
                    <line className="l4-size-guide-measure" x1="111" y1="210" x2="249" y2="210" markerStart="url(#size-guide-arrow)" markerEnd="url(#size-guide-arrow)" />
                    <circle className="l4-size-guide-marker" cx="180" cy="210" r="13" />
                    <text className="l4-size-guide-marker-text" x="180" y="215">A</text>
                    <line className="l4-size-guide-measure" x1="263" y1="36" x2="263" y2="329" markerStart="url(#size-guide-arrow)" markerEnd="url(#size-guide-arrow)" />
                    <circle className="l4-size-guide-marker" cx="263" cy="210" r="13" />
                    <text className="l4-size-guide-marker-text" x="263" y="215">B</text>
                    <path className="l4-size-guide-callout" d="M54 89 91 137" markerEnd="url(#size-guide-callout)" />
                    <circle className="l4-size-guide-marker" cx="49" cy="80" r="13" />
                    <text className="l4-size-guide-marker-text" x="49" y="85">C</text>
                    <path className="l4-size-guide-callout" d="M306 91 269 139" markerEnd="url(#size-guide-callout)" />
                    <circle className="l4-size-guide-marker" cx="311" cy="82" r="13" />
                    <text className="l4-size-guide-marker-text" x="311" y="87">D</text>
                  </>
                ) : (
                  <>
                    <line className="l4-size-guide-measure" x1="91" y1="218" x2="269" y2="218" markerStart="url(#size-guide-arrow)" markerEnd="url(#size-guide-arrow)" />
                    <circle className="l4-size-guide-marker" cx="180" cy="218" r="13" />
                    <text className="l4-size-guide-marker-text" x="180" y="223">A</text>
                    <line className="l4-size-guide-measure" x1="278" y1="56" x2="278" y2="330" markerStart="url(#size-guide-arrow)" markerEnd="url(#size-guide-arrow)" />
                    <circle className="l4-size-guide-marker" cx="278" cy="218" r="13" />
                    <text className="l4-size-guide-marker-text" x="278" y="223">B</text>
                    <path className="l4-size-guide-callout" d="M44 103 77 163" markerEnd="url(#size-guide-callout)" />
                    <circle className="l4-size-guide-marker" cx="38" cy="92" r="13" />
                    <text className="l4-size-guide-marker-text" x="38" y="97">C</text>
                    <path className="l4-size-guide-callout" d="M316 103 283 163" markerEnd="url(#size-guide-callout)" />
                    <circle className="l4-size-guide-marker" cx="322" cy="92" r="13" />
                    <text className="l4-size-guide-marker-text" x="322" y="97">D</text>
                  </>
                )}
              </svg>
            </div>
            <p className="l4-size-guide-callout-note">
              C e D identificam as medidas da manga listadas na tabela.
            </p>
          </section>

          <section className="l4-size-guide-data" aria-labelledby="l4-size-guide-table-title">
            <div className="l4-size-guide-data-heading">
              <h3 id="l4-size-guide-table-title">Medidas em centímetros</h3>
              <span>CM</span>
            </div>
            <p className="l4-size-guide-selection-note">
              Destaque visual para comparação; não altera o tamanho escolhido para compra.
            </p>
            <div className="l4-size-guide-table-wrap">
              <table className="l4-size-guide-table">
                <thead>
                  <tr>
                    <th scope="col">Tamanho</th>
                    <th scope="col" aria-label="A — Largura"><span>A</span><small>Largura</small></th>
                    <th scope="col" aria-label="B — Altura"><span>B</span><small>Altura</small></th>
                    <th scope="col" aria-label="C — Altura da manga"><span>C</span><small>Altura da manga</small></th>
                    <th scope="col" aria-label="D — Manga"><span>D</span><small>Manga</small></th>
                  </tr>
                </thead>
                <tbody>
                  {measurements.map((row) => {
                    const highlighted = visualSize === row.size;
                    return (
                      <tr className={highlighted ? "is-highlighted" : undefined} key={row.size}>
                        <th scope="row">
                          <button
                            className="l4-size-guide-size"
                            type="button"
                            aria-label={`Destacar tamanho ${row.size} no guia`}
                            aria-pressed={highlighted}
                            onClick={() => setVisualSize(row.size)}
                          >
                            {row.size}
                          </button>
                        </th>
                        <td>{row.width}</td>
                        <td>{row.height}</td>
                        <td>{displayMeasurement(row.sleeveHeight)}</td>
                        <td>{row.sleeve}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {selectedSize && !measurements.some((row) => row.size === selectedSize) ? (
              <p className="l4-size-guide-unlisted-size" role="note">
                O tamanho selecionado não possui medidas cadastradas neste guia.
              </p>
            ) : null}
            <div className="l4-size-guide-instructions">
              <p>{SIZE_GUIDE_COPY}</p>
              <strong>Tolerância de fabricação: ±2 cm.</strong>
            </div>
          </section>
        </div>

        <footer className="l4-size-guide-footer">BUILT FOR ADVENTURE.</footer>
      </DialogContent>
    </Dialog>
  );
}

function measurementsFor(fit: SizeGuideFit) {
  return SIZE_GUIDE_MEASUREMENTS[fit];
}
