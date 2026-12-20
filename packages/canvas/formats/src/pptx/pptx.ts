/**
 * Minimal PPTX writer (ECMA-376 / PresentationML): a 16:9 deck where each slide is one full-bleed picture
 * (the rendered frame), with the speaker notes stored as a real notes slide. The package is a store-only ZIP.
 * Parts follow what PowerPoint itself writes for an untitled blank deck: one master, one blank layout, a
 * theme for the deck and one for the notes master.
 */
import { isPng } from "../util/png";
import { utf8Encode } from "../util/bytes";
import { zipStore, type ZipEntry } from "../util/zip";

export interface PptxSlide {
	/** PNG or JPEG file bytes, rendered at the slide's 16:9 aspect ratio. */
	image: Uint8Array;
	/** Speaker notes; blank lines separate paragraphs. */
	notes?: string;
	/** Alt text of the picture, usually the frame name. */
	title?: string;
}

export interface PptxOptions {
	title?: string;
}

/** 13.333 in x 7.5 in, the PowerPoint 16:9 widescreen size, in EMU. */
const SLIDE_W = 12192000;
const SLIDE_H = 6858000;

const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT = "application/vnd.openxmlformats-officedocument.presentationml";
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const ROOT_NS = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;

// oxlint-disable-next-line no-control-regex -- removes characters XML 1.0 does not allow
const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

export function xmlEscape(value: string): string {
	return value.replace(INVALID_XML, "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const GROUP =
	'<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
	'<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const CLR_MAP =
	'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

function rels(items: readonly [id: string, type: string, target: string][]): string {
	return `${HEADER}<Relationships xmlns="${PKG_REL}">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join("")}</Relationships>`;
}

function theme(name: string): string {
	const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
	const line = (w: number) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/></a:ln>`;
	return (
		`${HEADER}<a:theme xmlns:a="${NS_A}" name="${xmlEscape(name)}"><a:themeElements>` +
		'<a:clrScheme name="Mewdraw"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1E1E1E"/></a:dk2><a:lt2><a:srgbClr val="F5F5F5"/></a:lt2>' +
		'<a:accent1><a:srgbClr val="6965DB"/></a:accent1><a:accent2><a:srgbClr val="E03131"/></a:accent2><a:accent3><a:srgbClr val="2F9E44"/></a:accent3><a:accent4><a:srgbClr val="F08C00"/></a:accent4><a:accent5><a:srgbClr val="1971C2"/></a:accent5><a:accent6><a:srgbClr val="9C36B5"/></a:accent6>' +
		'<a:hlink><a:srgbClr val="1971C2"/></a:hlink><a:folHlink><a:srgbClr val="6965DB"/></a:folHlink></a:clrScheme>' +
		'<a:fontScheme name="Mewdraw"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
		`<a:fmtScheme name="Mewdraw"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>` +
		`<a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst>` +
		"<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>" +
		`<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`
	);
}

function slideXml(index: number, title: string, mediaRel: string): string {
	return (
		`${HEADER}<p:sld ${ROOT_NS}><p:cSld><p:spTree>${GROUP}` +
		`<p:pic><p:nvPicPr><p:cNvPr id="2" name="Slide ${index}" descr="${xmlEscape(title)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
		`<p:blipFill><a:blip r:embed="${mediaRel}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
		`<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${SLIDE_W}" cy="${SLIDE_H}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>` +
		"</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"
	);
}

function notesXml(notes: string): string {
	const paragraphs = notes
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) =>
			line
				? `<a:p><a:r><a:rPr lang="en-US"/><a:t>${xmlEscape(line)}</a:t></a:r></a:p>`
				: '<a:p><a:endParaRPr lang="en-US"/></a:p>',
		)
		.join("");
	return (
		`${HEADER}<p:notes ${ROOT_NS}><p:cSld><p:spTree>${GROUP}` +
		'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>' +
		'<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>' +
		`<p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>` +
		"</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>"
	);
}

const NOTES_MASTER =
	`${HEADER}<p:notesMaster ${ROOT_NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}` +
	'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr>' +
	'<p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln></p:spPr></p:sp>' +
	'<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr>' +
	'<p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
	'<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/><a:lstStyle/><a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master text styles</a:t></a:r></a:p></p:txBody></p:sp>' +
	`</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/><p:notesStyle><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:notesStyle></p:notesMaster>`;

const MASTER =
	`${HEADER}<p:sldMaster ${ROOT_NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld>` +
	`<p:clrMap ${CLR_MAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
	"<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>";

const LAYOUT = `${HEADER}<p:sldLayout ${ROOT_NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

export function writePptx(slides: readonly PptxSlide[], opts: PptxOptions = {}): Uint8Array {
	if (slides.length === 0) throw new Error("writePptx: need at least one slide");
	const media = slides.map((slide) =>
		isPng(slide.image) ? "png" : slide.image[0] === 0xff && slide.image[1] === 0xd8 ? "jpeg" : "",
	);
	if (media.includes("")) throw new Error("writePptx: images must be PNG or JPEG");
	const title = opts.title ?? "Presentation";
	const entries: ZipEntry[] = [];
	const add = (name: string, data: string | Uint8Array) =>
		entries.push({ name, data: typeof data === "string" ? utf8Encode(data) : data });

	const overrides: [string, string][] = [
		["/ppt/presentation.xml", `${CT}.presentation.main+xml`],
		["/ppt/slideMasters/slideMaster1.xml", `${CT}.slideMaster+xml`],
		["/ppt/slideLayouts/slideLayout1.xml", `${CT}.slideLayout+xml`],
		["/ppt/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml"],
		["/ppt/notesMasters/notesMaster1.xml", `${CT}.notesMaster+xml`],
		["/ppt/theme/theme2.xml", "application/vnd.openxmlformats-officedocument.theme+xml"],
		["/docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"],
		["/docProps/app.xml", "application/vnd.openxmlformats-officedocument.extended-properties+xml"],
	];
	slides.forEach((slide, i) => {
		overrides.push([`/ppt/slides/slide${i + 1}.xml`, `${CT}.slide+xml`]);
		if (slide.notes) overrides.push([`/ppt/notesSlides/notesSlide${i + 1}.xml`, `${CT}.notesSlide+xml`]);
	});
	add(
		"[Content_Types].xml",
		`${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
			`<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>${overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join("")}</Types>`,
	);
	add(
		"_rels/.rels",
		rels([["rId1", "officeDocument", "ppt/presentation.xml"]]).replace(
			"</Relationships>",
			`<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`,
		),
	);
	const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
	add(
		"docProps/core.xml",
		`${HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
			`<dc:title>${xmlEscape(title)}</dc:title><dc:creator>Mewdraw</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
	);
	add(
		"docProps/app.xml",
		`${HEADER}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Mewdraw</Application><Slides>${slides.length}</Slides></Properties>`,
	);

	const presRels: [string, string, string][] = [
		["rId1", "slideMaster", "slideMasters/slideMaster1.xml"],
		["rId2", "notesMaster", "notesMasters/notesMaster1.xml"],
		["rId3", "theme", "theme/theme1.xml"],
	];
	slides.forEach((_, i) => presRels.push([`rId${i + 4}`, "slide", `slides/slide${i + 1}.xml`]));
	add("ppt/_rels/presentation.xml.rels", rels(presRels));
	add(
		"ppt/presentation.xml",
		`${HEADER}<p:presentation ${ROOT_NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
			`<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 4}"/>`).join("")}</p:sldIdLst>` +
			`<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
	);
	add("ppt/slideMasters/slideMaster1.xml", MASTER);
	add(
		"ppt/slideMasters/_rels/slideMaster1.xml.rels",
		rels([
			["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
			["rId2", "theme", "../theme/theme1.xml"],
		]),
	);
	add("ppt/slideLayouts/slideLayout1.xml", LAYOUT);
	add(
		"ppt/slideLayouts/_rels/slideLayout1.xml.rels",
		rels([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
	);
	add("ppt/theme/theme1.xml", theme("Mewdraw"));
	add("ppt/theme/theme2.xml", theme("Mewdraw notes"));
	add("ppt/notesMasters/notesMaster1.xml", NOTES_MASTER);
	add("ppt/notesMasters/_rels/notesMaster1.xml.rels", rels([["rId1", "theme", "../theme/theme2.xml"]]));

	slides.forEach((slide, i) => {
		const n = i + 1;
		const slideRels: [string, string, string][] = [
			["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
			["rId2", "image", `../media/image${n}.${media[i]}`],
		];
		if (slide.notes) slideRels.push(["rId3", "notesSlide", `../notesSlides/notesSlide${n}.xml`]);
		add(`ppt/slides/slide${n}.xml`, slideXml(n, slide.title ?? `Slide ${n}`, "rId2"));
		add(`ppt/slides/_rels/slide${n}.xml.rels`, rels(slideRels));
		add(`ppt/media/image${n}.${media[i]}`, slide.image);
		if (slide.notes) {
			add(`ppt/notesSlides/notesSlide${n}.xml`, notesXml(slide.notes));
			add(
				`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`,
				rels([
					["rId1", "notesMaster", "../notesMasters/notesMaster1.xml"],
					["rId2", "slide", `../slides/slide${n}.xml`],
				]),
			);
		}
	});
	return zipStore(entries);
}
