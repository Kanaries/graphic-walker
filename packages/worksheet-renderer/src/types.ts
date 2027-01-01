/** Discrete members may be acyclic arrays or plain records. Numeric pairs retain their bin semantics. */
export type Value = string | number | bigint | boolean | Date | null | undefined | readonly Value[] | { readonly [key: string]: Value };
export type Row = Record<string, any>;
/**
 * 'expr' is an aggregate the host defines, such as a ratio of two sums. `field` names it; the host's
 * computation works its value out per group from an expression of its own. The sheet only asks for
 * it at each grain it draws and reads the result.
 */
export type Aggregate = 'sum' | 'mean' | 'median' | 'min' | 'max' | 'count' | 'distinctCount' | 'variance' | 'stdev' | 'expr';
export interface FieldInstance {
    id: string;
    field: string;
    label: string;
    display: 'discrete' | 'continuous';
    /** A continuous dimension still groups the query and is exported with the
     * dimensions, even when its values supply box plot statistics. */
    dimension?: boolean;
    /**
     * 'time' reads Dates, ISO strings or epoch milliseconds. A continuous field then draws a
     * calendar axis; a discrete one labels its members as dates instead of raw values.
     * 'bin' uses a numeric [lower, upper] pair. Bars and rectangles span the interval.
     * Size, opacity and text positions use the lower bound. Other point positions use the midpoint.
     */
    scale?: 'linear' | 'time' | 'bin';
    /** Calendar unit used for grouping, tick boundaries, member labels and date sectors. */
    timeUnit?: TimeUnit;
    /**
     * Milliseconds added to every time of this field before it is placed or labelled. Labels are
     * written in UTC, so a host that wants another zone passes that zone's offset here.
     * Use `epoch` for numbers, bigints, Dates and integer text with at least nine digits,
     * `date` for text naming a day, month or year only (read as UTC), and `dateTime` for
     * other text. An optional `zoned` overrides `dateTime` for timestamps ending in Z or
     * a numeric zone offset. Set `adjustLocalDateTime` to undo the machine's offset at
     * the parsed date before applying `dateTime`. 'local' uses the machine's offset at the given instant.
     */
    timeOffset?: number | 'local' | { epoch: number; date: number; dateTime: number; zoned?: number; adjustLocalDateTime?: boolean };
    /** Whether a linear axis for this field starts from zero. Defaults to true; a time axis never does. */
    zero?: boolean;
    aggregate?: Aggregate;
}
/**
 * Settings of the value axes on one shelf, or of one channel. What is left out follows the data.
 */
export interface ScaleOptions {
    type?: import('./warp').ScaleType;
    /** Fixed ends of the range. Marks outside a fixed axis range are cut off at the edge of their pane. */
    min?: number;
    max?: number;
    /**
     * Channels only: what the lowest and the highest value turn into. For opacity, two numbers
     * between 0 and 1. For size, px: the area of a point in square px, the thickness of a bar or box,
     * the length of a tick, the width of a line, the font size of text.
     */
    range?: [number, number];
    /** Explicit member order for a discrete channel, including unobserved members. */
    members?: Value[];
    /** Each populated pane gets its own members or numeric range and a labelled legend. */
    independent?: boolean;
}
/** Axis output pixels are measured from the pane's left or top edge. An omitted
 * endpoint follows the pane size. Only continuous Y runs from bottom to top. */
export interface AxisScaleOptions extends Omit<ScaleOptions, 'range'> {
    range?: [number?, number?];
}
/** Polar ranges are in radians for theta and pixels for radius. Either end can follow the cell size. */
export interface PolarScaleOptions extends Omit<ScaleOptions, 'range'> {
    range?: [number?, number?];
    /** Resolve numeric domains and category bands per cell instead of across the sheet. */
    independent?: boolean;
}
export type TimeUnit = 'year' | 'quarter' | 'month' | 'week' | 'day' | 'hour' | 'minute' | 'second' | 'iso_year' | 'iso_week';
export type AxisExpr =
    | { kind: 'empty' }
    | { kind: 'field'; instanceId: string }
    | { kind: 'nest' | 'cross'; items: AxisExpr[] }
    | { kind: 'concat'; items: AxisExpr[] };
/**
 * shared: one range per measure for the whole sheet.
 * prefix: one range per measure inside each outermost header on the same axis.
 * independent: one range per row or column of panes.
 * pane: a separate range and visible ticks for each populated facet intersection.
 */
export type ScaleScope = 'shared' | 'independent' | 'prefix' | 'pane';
/** Fields read in one wide query, then expanded to a series name and value per measure. */
export interface MeasureFold {
    key: string;
    value: string;
    fields: { field: string; label: string; aggregate?: Aggregate }[];
}
export interface WorksheetSpec {
    kind: 'worksheet';
    specVersion: 2;
    instances: Record<string, FieldInstance>;
    fold?: MeasureFold;
    rows: AxisExpr;
    columns: AxisExpr;
    /**
     * Draw all branches from one projection of the source rows. The axes and mark
     * channels must be unaggregated. A field list sets the preferred column order,
     * limited to the fields actually drawn. Member ordering can still ask for totals.
     */
    shareRawRows?: boolean | string[];
    /**
     * point is a hollow circle, circle a filled one, tick a short line across the value axis.
     * trail joins positions with a width set separately at each vertex.
     * area fills from the start of each mark's interval to its end, joined along the other axis.
     * arc draws one pie per cell of the table; rows and columns then take dimensions only.
     * boxplot summarises one continuous axis at each position of the other axis.
     */
    mark: 'bar' | 'point' | 'circle' | 'tick' | 'line' | 'trail' | 'area' | 'rect' | 'text' | 'arc' | 'boxplot';
    /** Allow a positioned area with only categories or a single bin axis.
     * It keeps its axes, records and hit targets without filling a region. */
    allowCategoricalArea?: boolean;
    /** Extend rectangles to zero on value axes, or to the start of exact time, log and zero-disabled axes.
     * A drilled date spans its own calendar period. Without this setting rectangles remain compact cells.
     * Binned axes always use both bin edges. */
    rectFromBaseline?: boolean;
    /** Repeated views can select different automatic marks. Indexed by row and column branch, before faceting. */
    views?: {
        mark: 'bar' | 'point' | 'tick' | 'line';
        sizeRange?: [number, number];
        /** Detail or Shape fields used only for identification in this view. */
        tooltipOnly?: string[];
    }[][];
    /** A discrete field gives one color per member. A continuous field, aggregated or not, gives a continuous scale. */
    color?: string;
    /**
     * Dimensions split marks without coloring them. Measures add values to tooltips
     * and exports without splitting series. On a box plot, Details sets the observation
     * grain while color, size and opacity separate boxes.
     */
    detail?: string[];
    /** Fields retained in the query, tooltip, selection and export that do not split paths or encode mark appearance. */
    tooltip?: string[];
    /**
     * A number sizes a slice. A category gives one sector per distinct member,
     * a date sets the angle from the origin, and a bin sets both bounds.
     * Without angle or radius every record gets the same share.
     */
    angle?: string;
    /** A number gives a radial extent. Categories form concentric bands. With an angle,
     * two numeric fields draw overlapping sectors, one numeric field stacks within the other. */
    radius?: string;
    /**
     * The value written by text marks; without it a text mark shows the measure it is positioned
     * by. On a box plot it sets the observation grain like detail. On other marks it is a label
     * written next to the mark, or inside it where it fits.
     * Labels that would run into each other are left out.
     */
    text?: string;
    /**
     * Sizes marks by a field: the area of points, the thickness of bars and boxes, the length of ticks, the
     * width of lines, the font size of text, the side of heat map cells. A measure sizes from
     * zero; a dimension gives each member its own step.
     */
    size?: string;
    /** Makes marks more or less opaque by value on a continuous scale or by rank for discrete members. */
    opacity?: string;
    /** One symbol per distinct result value, including numeric measures. Applies to points, circles, line and trail vertices. */
    shape?: string;
    /** String order for inferred discrete domains, Cartesian stacks and box groups. Axes and explicit palettes retain their own order. */
    categoryOrder?: 'natural' | 'lexical';
    /** `rows` and `columns` set bounds for each continuous axis on the shelf. Time bounds are display timestamps in ms. A time axis ignores the scale type. */
    scales?: { rows?: AxisScaleOptions; columns?: AxisScaleOptions; color?: ScaleOptions; size?: ScaleOptions; opacity?: ScaleOptions; shape?: Pick<ScaleOptions, 'independent'>; theta?: PolarScaleOptions; radius?: PolarScaleOptions };
    /**
     * How bars and areas that share a position pile up. They stack end to end unless this is
     * false, in which case they overlap from the zero line. 'normalize' stacks their shares of
     * the pile, so every pile runs from 0 to 100%. 'center' stacks them end to end with the
     * pile centered halfway up the largest pile. Both pile magnitudes, whatever the sign.
     * Lines, points, circles, ticks and text use cumulative endpoints for both modes.
     * Arcs stack a single measure within each band of the other channel. With two
     * measures only explicit 'normalize' and 'center' stack the angle at each radius.
     * With false each sector or disc spans from its own baseline to the value.
     * Smaller sectors are painted last within a band. A lone measure centers
     * within each pie unless its scale is explicitly shared across cells.
     * Non-linear value scales and other marks keep individual values without stacking.
     */
    stack?: boolean | 'normalize' | 'center';
    /**
     * How far a value axis range is shared. One value applies to both shelves; `rows` and `columns`
     * set it for the value axes on each shelf, and a shelf left out shares its ranges across the sheet.
     */
    scaleScope?: ScaleScope | { rows?: ScaleScope; columns?: ScaleScope };
    sort?: 'ascending' | 'descending';
    /**
     * Member order per field instance, overriding sort. A list gives the order outright;
     * members it omits follow in value order. A measure orders the members by its value.
     */
    order?: Record<string, 'ascending' | 'descending' | Value[] | MeasureOrder>;
    /**
     * Keeps only the first `rows` records of each result, as a query limit does. With `by`
     * the records are first ordered by that field, which makes it a top or bottom N.
     * Ties use each instance in `thenBy` in turn, in the same direction.
     */
    limit?: { rows: number; by?: string; thenBy?: string[]; direction?: 'ascending' | 'descending' };
    /** The host filters grouped results before drawing. Line clicks need the surviving group keys. */
    hasAggregateFilter?: boolean;
    /** Where the innermost column headers go. By default at the bottom when rows carry a value axis, as in Tableau. */
    innerColumnHeader?: 'top' | 'bottom';
    filters?: { field: string; values: Value[] }[];
    /** Extent of one continuous axis slot. */
    pane?: { width?: number; height?: number };
    /** Step of one discrete member. Every member on an axis gets the same step. */
    band?: { width?: number; height?: number };
    /** Scale the steps so the sheet fills the available width, height or both. */
    fit?: 'width' | 'height' | 'both';
    /**
     * Lets the continuous axis slots share the room the window leaves over, in width, height or
     * both. Member steps keep their size, so three bars stay three narrow bars in a wide window.
     * A sheet that does not fit with every slot at its least size scrolls. Pies grow as squares,
     * and only with 'both'. Where `fit` is set too, `fit` wins.
     */
    stretch?: 'width' | 'height' | 'both';
}
/**
 * Orders the members of a dimension by an aggregated measure. The measure is computed per
 * member inside its parent headers on the same axis, over everything else in the sheet, so
 * each parent group is ordered on its own, as Tableau's nested sort is. Members without a
 * value come last in either direction.
 */
export interface MeasureOrder { by: string; direction?: 'ascending' | 'descending' }
// A structural subset of Graphic Walker's IComputationFunction protocol.
// Keep the renderer independent of the host's React/store/query implementation.
export interface QueryPayload {
    workflow: (
        | { type: 'filter'; filters: { fid: string; rule: { type: 'one of'; value: any[] } }[] }
        | { type: 'view'; query: ViewQuery[] }
        | { type: 'sort'; by: string[]; sort: 'ascending' | 'descending' }
    )[];
    /** Number of result rows to return, counted after every step. */
    limit?: number;
}
/** 'raw' returns the listed fields of every source row, duplicates included. Unaggregated intervals and box plots need every observation. */
export type ViewQuery =
    | { op: 'aggregate'; groupBy: string[]; measures: { field: string; agg: Aggregate; asFieldKey: string }[] }
    | { op: 'raw'; fields: string[] };
export type Computation = (payload: QueryPayload) => Promise<Row[]>;
export interface AxisBranch {
    id: string;
    facets: FieldInstance[];
    position?: FieldInstance;
    order: number;
}
export interface QueryTask {
    id: string;
    groupBy: string[];
    measures: FieldInstance[];
    /** Every source row is wanted, not one row per group. */
    raw?: boolean;
    /** Projection from source columns to the logical grain of a folded sheet. */
    fold?: { key: string; values: string[]; sources: { label: string; keys: string[] }[]; rankTotal: boolean };
    payload: QueryPayload;
}
export interface Binding {
    row: AxisBranch;
    column: AxisBranch;
    taskId: string;
}
/** Where the values that order the members of one field under one chain of parent fields come from. */
export interface Ranking {
    instanceId: string;
    /** The fields above it on its axis, outermost first. */
    parents: FieldInstance[];
    by: FieldInstance;
    direction: 'ascending' | 'descending';
    taskId: string;
}
/** Resolve host settings after executing the query. Values include duplicates
 * and use the result alias of the exact measure, also on repeated shelves. */
export type ScaleResolver = (
    spec: WorksheetSpec,
    axes: { rows: FieldInstance[]; columns: FieldInstance[] },
    values: (field: FieldInstance) => Value[]
) => Pick<WorksheetSpec, 'scales' | 'views' | 'order'> & { axisScales?: Record<string, AxisScaleOptions> };

export interface Plan {
    /** Position settings for each terminal field, including categorical domains. */
    axisScales?: Record<string, AxisScaleOptions>;
    /** Bound to the query result, so resizing, scrolling and image exports share the same mapping. */
    colorMapping?: ColorMapping;
    spec: WorksheetSpec;
    rows: AxisBranch[];
    columns: AxisBranch[];
    tasks: QueryTask[];
    bindings: Binding[];
    rankings: Ranking[];
}
export interface PathPart { instanceId: string; value: Value }
export interface AxisScale {
    domain: [number, number];
    ticks: number[];
    /** Tick labels when they are not plain numbers, as on a time axis. */
    labels?: string[];
    /** Explicit projection from the left (X) or bottom (Y) of a slot. A reversed range has a negative span. */
    output?: { start: number; span: number };
    /** Minimum data gap for continuous bars, or mean projected gap for continuous boxes. */
    step?: number;
    /** Names the range this axis shows. Every leaf that shares the range has the same key; a zoom is stored under it. */
    key?: string;
    /** The range the data and the axis settings ask for. It differs from `domain` while the axis is zoomed or panned. */
    full?: [number, number];
    /** A constant time scale adds padding. Its only real date remains the rectangle baseline. */
    singleDate?: number;
    /** How values are spread along the axis. Linear when absent. */
    type?: import('./warp').ScaleType;
    /** Both ends of the range need clearance for centered labels. */
    balancedInsets?: boolean;
    /** An end of the range was set by hand, so some marks may lie outside it. */
    fixed?: boolean;
}
/**
 * One layout position along an axis. A discrete terminal field contributes one leaf per
 * member, a continuous terminal field one leaf per axis slot.
 */
export interface AxisLeaf {
    id: string;
    index: number;
    branch: AxisBranch;
    /** Header path: the facets, then the member when the terminal field is discrete. */
    path: PathPart[];
    kind: 'band' | 'continuous' | 'single';
    /** Index of the pane group this leaf belongs to. */
    group: number;
    offset: number;
    size: number;
    scale?: AxisScale;
}
/** The extent of a pane along one axis: a contiguous run of leaves below one facet path. */
export interface AxisGroup {
    /** Size allocated to one member by the layout, before any pixel range is applied. */
    layoutStep?: number;
    id: string;
    index: number;
    branch: AxisBranch;
    path: PathPart[];
    /** Half-open leaf range. */
    start: number;
    end: number;
    offset: number;
    size: number;
    /** Local category output coordinates. Bands increase from the top or left. */
    bandRange?: AxisScaleOptions['range'];
    /** Screen order runs opposite to the logical member order. */
    reversed?: boolean;
}
export interface HeaderSpan {
    key: string;
    part: PathPart;
    /** Half-open leaf range. */
    start: number;
    end: number;
}
export interface AxisLayout {
    axis: 'row' | 'column';
    leaves: AxisLeaf[];
    groups: AxisGroup[];
    /** Space between groups for the adjacent pane's axis. */
    gap?: number;
    /** Header spans per level, ordered by leaf position. */
    levels: HeaderSpan[][];
    /** Field labels per header level. */
    captions: string[];
    size: number;
}
/** The task that supplied a clicked pane, kept separate from the public selection. */
export interface MarkQuery {
    payload: QueryPayload;
    /** Members of a line after aggregate filters and row limits, never a vertex selection. */
    path?: readonly Row[];
    box?: BoxCoordinates & {
        temporal: boolean;
        /** Validate dates after the same shift used to compute the box. */
        timeOffset?: FieldInstance['timeOffset'];
        dimensions: string[];
        /** Columns in the wide grouped result for each measure contributing to this box. */
        folded?: BoxCoordinates[];
    };
}
interface BoxCoordinates {
    valueKey: string;
    aggregates: { key: string; label: string; value: unknown }[];
}
export interface Selection {
    /** Identity of the mark: its branch pair and dimension values. Survives scrolling and re-sorting. */
    id: string;
    paneId: string;
    rowPath: PathPart[];
    columnPath: PathPart[];
    predicates: { field: string; value: Value }[];
    values: Row;
}
export interface PaneMark {
    record: Row;
    /** Leaf indices on each axis. */
    row: number;
    column: number;
    /**
     * Value interval on the continuous axis. NaN when the record has no value.
     * For an arc, shares of a full turn, or of the radial span when only radius is set.
     * For a box, the whisker ends.
     */
    start: number;
    end: number;
    /** Requested area (length for ticks) of a symbol sharing the single unpositioned cell. */
    symbolSize?: number;
    /** Inner and outer shares of the radial scale when both polar coordinates are present. */
    radii?: [number, number];
    /** Final polar geometry in turns and pixels, shared by all viewports. */
    sector?: { start: number; end: number; inner: number; outer: number };
    /** A slice's share of its stack, independent of any chosen angular domain or range. */
    angleShare?: number;
    /** Sum of the raw Y values at this X position in this pane. */
    stackTotal?: number;
    /** Sum of absolute angle values for a signed pie, or zero if the pie has no angular extent. */
    magnitudeTotal?: number;
    /** Under a normalized stack: the mark's share of its pile, between 0 and 1. */
    share?: number;
    /** Set on the one mark that stands for a whole box. Its record holds the grouping values and the median. */
    box?: BoxSummary;
    /** A record outside the whiskers of its box, drawn on its own. */
    outlier?: boolean;
    /** Which share of the member step the mark takes when several series sit side by side: index and count. */
    slot?: [number, number];
}
/** Tukey box: quartiles, and whiskers at the furthest records within 1.5 times the box length. */
export interface BoxSummary { low: number; q1: number; median: number; q3: number; high: number; count: number }
export interface Pane {
    id: string;
    row: AxisGroup;
    column: AxisGroup;
    records: Row[];
    marks: PaneMark[];
    /** Continuous slots with their own scales when the axis varies across a row or column. */
    xAxis?: AxisLeaf;
    yAxis?: AxisLeaf;
    xDomain: [number, number];
    yDomain: [number, number];
    /** Independent categorical channels restart their ordering in each populated pane. */
    members?: Partial<Record<import('./channels').LegendBlock['channel'], Value[]>>;
    /** Colors sampled using this pane's category count. */
    palette?: string[];
    /** The pane's own range on a channel that is set to range independently. */
    domains?: { color?: [number, number]; size?: [number, number]; opacity?: [number, number] };
}
/** A host may order the members on color, supply their palette, or define a continuous ramp. */
export interface ColorMapping {
    domain?: Value[];
    range?: string[];
    /** A continuous scheme sampled at one position per category. */
    sample?: (count: number) => string[];
    min?: number;
    max?: number;
    /** Interior values of a numeric domain, such as the center of a diverging scale. */
    stops?: number[];
    /** Interior samples for a time interpolator that already positions its own stops. */
    legendFractions?: number[];
    interpolate?: (fraction: number) => string;
}
export type ColorSource = ColorMapping | ((values: Value[]) => ColorMapping | undefined);
export interface ColorScale {
    field: FieldInstance;
    domain: [number, number];
    diverging: boolean;
    type?: import('./warp').ScaleType;
    /** A host-specified domain runs in its declared order, even for negative measures. */
    ordered?: boolean;
    stops?: number[];
    interpolate?: ColorMapping['interpolate'];
}
/** Fixed chrome around the scrolling body, in CSS px. */
export interface Frame {
    left: number;
    top: number;
    bottom: number;
    /** Width of the complete legend strip. Zero when no channel needs a legend. */
    right: number;
    /** Height of the innermost column header level when it is drawn under the body, else 0. */
    bottomHeaderHeight: number;
    rowHeaderWidths: number[];
    columnHeaderHeights: number[];
    /** The innermost column header level is drawn vertically. */
    rotateColumnLabels: boolean;
    columnCaptionHeight: number;
    yAxisWidth: number;
}
export type WorksheetWarning = {
    axis: 'x' | 'y' | 'theta' | 'radius';
    /** Source field id and the label of this axis, including its aggregation. */
    field: string;
    label: string;
    /** How many marks, slots or facet ranges were affected. */
    count: number;
} & (
    | { code: 'axis-range-fallback'; reason: 'collapsed' | 'oversized' }
    | { code: 'axis-slots-export'; reason: 'png' | 'svg' | 'png-svg' }
    | { code: 'axis-slots-omitted'; reason: 'domain-size' }
    | { code: 'log-axis-omitted'; reason: 'zero' | 'negative' | 'positive' }
    | { code: 'axis-value-omitted'; reason: 'missing' | 'invalid-number' | 'invalid-date' }
);
export interface WorksheetModel {
    /** Omissions and layout warnings for the complete sheet. */
    warnings?: WorksheetWarning[];
    /** How numbers, dates and the sheet's own words are written. */
    format: import('./formats').Format;
    /** The spans of the fields on size and opacity, and the members of the field on shape. */
    channels: { size?: import('./channels').ChannelScale; opacity?: import('./channels').ChannelScale; shape?: import('./channels').ChannelScale };
    /** What the legend strip shows, top to bottom. */
    legends: import('./channels').LegendBlock[];
    legendHeight: number;
    /** Untruncated legend width for complete image exports. */
    legendWidth?: number;
    plan: Plan;
    rows: AxisLayout;
    columns: AxisLayout;
    panes: Pane[];
    paneIndex: Map<string, Pane>;
    frame: Frame;
    width: number;
    height: number;
    colors: Value[];
    colorScale?: ColorScale;
    /** Largest number of side-by-side boxes at a member. Size uses one width scale across members. */
    boxSlotCount?: number;
    /** Categorical box positions shared by the full sheet and each exported view. */
    boxSlots?: { fields: FieldInstance[]; positions: Map<string, number> };
}
export const field = (instanceId: string): AxisExpr => ({ kind: 'field', instanceId });
export const nest = (...items: AxisExpr[]): AxisExpr => ({ kind: 'nest', items });
export const concat = (...items: AxisExpr[]): AxisExpr => ({ kind: 'concat', items });
export const groupsMarks = (field: FieldInstance) => !field.aggregate && (field.display === 'discrete' || field.dimension === true);
export const resultKey = (instance: FieldInstance) => instance.aggregate ? `__ws_${instance.id}` : instance.field;
