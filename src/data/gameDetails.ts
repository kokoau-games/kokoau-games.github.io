// Images and long-form text for each game page. Short facts (name, links, platforms) live in games.json.
import type { ImageMetadata } from "astro";

import zasahCapsule from "../assets/images/games/zasah/capsule.png";
import zasahCover from "../assets/images/games/zasah/cover.png";
import zasahClub from "../assets/images/games/zasah/shot_club.png";
import zasahCollege from "../assets/images/games/zasah/shot_college.png";
import zasahGun from "../assets/images/games/zasah/shot_gun.png";
import zasahScene from "../assets/images/games/zasah/scene.jpg";

import skyCapsule from "../assets/images/games/skypilot/capsule.jpg";
import skyCover from "../assets/images/games/skypilot/cover.png";
import skyBoeing from "../assets/images/games/skypilot/screenshot_02_boeing-final.jpg";
import skySpitfire from "../assets/images/games/skypilot/screenshot_03_spitfire.jpg";
import skyHornet from "../assets/images/games/skypilot/screenshot_05_hornet-carrier.jpg";
import skyNight from "../assets/images/games/skypilot/screenshot_07_night-approach.jpg";
import skySunset from "../assets/images/games/skypilot/screenshot_09_cessna-sunset.jpg";

import tichoCapsule from "../assets/images/games/ticho/capsule.jpg";

export interface GameDetails {
	capsule: ImageMetadata;
	cover?: ImageMetadata;
	screenshots: { image: ImageMetadata; alt: string }[];
	summary: string[];
	features: string[];
	/** Planned updates, grouped by period (e.g. a year). */
	roadmap?: { period: string; items: string[] }[];
}

export const gameDetails: Record<string, GameDetails> = {
	zasah: {
		capsule: zasahCapsule,
		cover: zasahCover,
		screenshots: [
			{ image: zasahClub, alt: "Neon nightclub raid seen through the bodycam" },
			{ image: zasahCollege, alt: "Clearing a college corridor" },
			{ image: zasahGun, alt: "Weapon close-up" },
			{ image: zasahScene, alt: "Dark warehouse lit by a flashlight" }
		],
		summary: [
			"Zásah Sklad 7 is a tactical police shooter seen through a bodycam. You lead a small squad into a dark warehouse, a hospital, a college and a neon nightclub. Suspects hide in the dark, hostages need you, and every shot is on the record.",
			"Play it fast with the rifle, or by the book with the taser, beanbag and pepperball, arrests and cuffs. Your rating at the end shows which one it was."
		],
		features: [
			"Grainy bodycam look with timestamp, REC light and flashlight",
			"Several maps: warehouse, hospital, college and nightclub",
			"Lethal and less-lethal gear: pistols, SMG, carbine, shotgun, marksman rifle, taser, beanbag, pepperball",
			"Hostages, arrests and achievements such as No Shots Fired and Leave No One Behind",
			"Weapon skins, plus the optional Futuristic Tactical pack: the future-tech VX-9 SMG, KS-X shotgun and ARC-7 marksman rifle with glowing accents, 5 weapon skins (Hex, Neon circuit, Plasma, Carbon, Gold) and 4 futuristic tactical uniforms",
			"Plays in the browser and on Android, in English and Slovak"
		],
		roadmap: [
			{
				period: "2027",
				items: [
					"New free weapons: Vityaz-SN, HK VP70Z, MCX SBR, XM7 and P90",
					"New standalone paid DLC with a CIA SAG uniform for military-style special operations",
					"Release on Steam and Google Play"
				]
			}
		]
	},
	"sky-pilot-3d": {
		capsule: skyCapsule,
		cover: skyCover,
		screenshots: [
			{ image: skyHornet, alt: "F/A-18 Hornet on an aircraft carrier" },
			{ image: skyBoeing, alt: "Boeing 737 on final approach" },
			{ image: skySpitfire, alt: "Spitfire over the valley" },
			{ image: skyNight, alt: "Night approach with runway lights" },
			{ image: skySunset, alt: "Cessna at sunset" }
		],
		summary: [
			"Sky Pilot 3D is a free 3D flight simulator for Windows and Android. Take off from a quiet valley airfield, cross the sea to the snowy High Tatras, push an F-16 through the sound barrier, or land an F/A-18 Hornet on an aircraft carrier.",
			"It is easy to pick up in assisted mode. With realistic physics, a cold and dark start and full checklists, it also has plenty of depth for sim fans."
		],
		features: [
			"7 aircraft: Cessna 172, Extra 330, Spitfire, F-16, F/A-18 Hornet, Boeing 737-800 and a Cessna seaplane",
			"Real places: the High Tatras, the Danube lowland with Bratislava and Vienna, Košice, plus a valley island",
			"Clickable cockpits, cold and dark start, checklists, ILS and an autopilot",
			"Voiced ATC, AI traffic, dynamic weather and real time of day",
			"Dogfights, missions, flight lessons, a career with ranks and achievements",
			"Keyboard, mouse, gamepad, joystick or touch controls"
		]
	},
	ticho: {
		capsule: tichoCapsule,
		screenshots: [],
		summary: [
			"Ticho (Slovak for “silence”) is a first-person stealth horror game. After dark the town is empty. Almost. Blind creatures roam the streets and houses, and they hear everything.",
			"A car waits at the edge of town. Find three fuel cans and escape. Search houses for weapons, ammo, batteries and medkits, but remember: every shot is heard by the whole street."
		],
		features: [
			"Sound is the danger: footsteps, doors and gunshots attract the creatures",
			"Optional microphone mode: the game can hear you, too",
			"Storms that hide your noise, with rain and thunder",
			"A whole town of houses to search"
		]
	}
};

export function getGameDetails(slug: string): GameDetails {
	const details = gameDetails[slug];
	if (!details) throw new Error(`No entry in gameDetails.ts for game "${slug}"`);
	return details;
}
