import type { ShaderDef } from '../types'
import { analogPrint } from './analog-print'
import { midnightAura } from './aura-presets'
import { filmScan } from './film-scan'
import { glassLogo } from './glass-logo'
import { amberDusk, prismOrb, solarHaze, violetDusk } from './grain-glow'
import { amberBeam, emberRays, horizonFlare } from './light-presets'
import { bokeh, frostedGlass, motionPan } from './photo-blur'
import { emberSwirl, sageBrush } from './paint-streaks'
import { fernRipple } from './ripple-streaks'
import { silkFolds } from './silk-folds'
import { silkSmoke } from './silk-smoke'
import { mossDrape } from './soft-drape'
import { softFocus } from './soft-focus'
import { frondShadow, pearlMist, tangerineDrift } from './soft-shapes'

// Add new shaders here — they show up in the shader picker automatically,
// grouped by their `category` (in the order the categories first appear here).
export const shaders: ShaderDef[] = [
  // Photo effects (upload a photo)
  softFocus,
  frostedGlass,
  bokeh,
  motionPan,
  analogPrint,
  filmScan,
  // Generative (no image)
  silkFolds,
  silkSmoke,
  emberRays,
  horizonFlare,
  amberBeam,
  midnightAura,
  mossDrape,
  fernRipple,
  sageBrush,
  emberSwirl,
  prismOrb,
  solarHaze,
  violetDusk,
  amberDusk,
  tangerineDrift,
  pearlMist,
  frondShadow,
  // Logo (upload a logo)
  glassLogo,
]
