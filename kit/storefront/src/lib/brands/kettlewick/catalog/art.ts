import ashwoodTurner from './art/ashwood-turner.svg?raw';
import bakewellDish from './art/bakewell-dish.svg?raw';
import clearlineCanister from './art/clearline-canister.svg?raw';
import columnGlass from './art/column-glass.svg?raw';
import dailyCrock from './art/daily-crock.svg?raw';
import fieldApron from './art/field-apron.svg?raw';
import gatheringPitcher from './art/gathering-pitcher.svg?raw';
import harthPan from './art/harth-pan.svg?raw';
import hearthTrivet from './art/hearth-trivet.svg?raw';
import hollowServingSpoon from './art/hollow-serving-spoon.svg?raw';
import linenWeaveNapkin from './art/linen-weave-napkin.svg?raw';
import lowTideBowl from './art/low-tide-bowl.svg?raw';
import marketBasket from './art/market-basket.svg?raw';
import meadowDinnerPlate from './art/meadow-dinner-plate.svg?raw';
import meadowSidePlate from './art/meadow-side-plate.svg?raw';
import morrowDutchOven from './art/morrow-dutch-oven.svg?raw';
import morrowStockpot from './art/morrow-stockpot.svg?raw';
import pantryLabelSet from './art/pantry-label-set.svg?raw';
import reedRunner from './art/reed-runner.svg?raw';
import stoneLiddedJar from './art/stone-lidded-jar.svg?raw';
import sundayBoard from './art/sunday-board.svg?raw';
import supperThrow from './art/supper-throw.svg?raw';
import tidelineSaucepan from './art/tideline-saucepan.svg?raw';
import windowCloth from './art/window-cloth.svg?raw';

const art = { 'ashwood-turner': ashwoodTurner, 'bakewell-dish': bakewellDish, 'clearline-canister': clearlineCanister, 'column-glass': columnGlass, 'daily-crock': dailyCrock, 'field-apron': fieldApron, 'gathering-pitcher': gatheringPitcher, 'harth-pan': harthPan, 'hearth-trivet': hearthTrivet, 'hollow-serving-spoon': hollowServingSpoon, 'linen-weave-napkin': linenWeaveNapkin, 'low-tide-bowl': lowTideBowl, 'market-basket': marketBasket, 'meadow-dinner-plate': meadowDinnerPlate, 'meadow-side-plate': meadowSidePlate, 'morrow-dutch-oven': morrowDutchOven, 'morrow-stockpot': morrowStockpot, 'pantry-label-set': pantryLabelSet, 'reed-runner': reedRunner, 'stone-lidded-jar': stoneLiddedJar, 'sunday-board': sundayBoard, 'supper-throw': supperThrow, 'tideline-saucepan': tidelineSaucepan, 'window-cloth': windowCloth } as const;

export function productArt(slug: keyof typeof art): string {
	return `data:image/svg+xml,${encodeURIComponent(art[slug])}`;
}
