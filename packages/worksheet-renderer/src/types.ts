/** A pair of numbers is a bin: the range of values one member of a binned field covers. */
export type Value = string | number | boolean | Date | null | undefined | readonly number[];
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
    /** A continuous dimension on a visual channel groups marks by its original value, even on a gradient. */
    dimension?: boolean;
    /**
     * 'time' reads Dates, ISO strings or epoch milliseconds. A continuous field then draws a
     * calendar axis or uses the elapsed time on a channel. A discrete field labels its members as dates.
     */
    scale?: 'linear' | 'time';
    /** The calendar unit a time field was truncated to. Names the period when labelling its members. */
    timeUnit?: TimeUnit;
    /**
     * Milliseconds added to every time of this field before it is placed or labelled. Labels are
     * written in UTC, so a host that wants another zone passes that zone's offset here.
     * Stored times come in three kinds that a host may need to shift differently: `epoch` for
     * numbers and Dates, `date` for text that names a day, month or year only, which is read
     * as UTC, and `dateTime` for any other text, which is read in the machine's own zone
     * unless it names one.
     */
    timeOffset?: number | { epoch: number; date: number; dateTime: number };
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
     * between 0 and 1. For size, px: the area of a point in square px, the thickness of a bar,
     * the length of a tick, the width of a line, the font size of text.
     */
    range?: [number, number];
    /** Each populated pane gets its own members or numeric range and a labelled legend. */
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
export interface WorksheetSpec {
    kind: 'worksheet';
    specVersion: 2;
    instances: Record<string, FieldInstance>;
    rows: AxisExpr;
    columns: AxisExpr;
    /**
     * point is a hollow circle, circle a filled one, tick a short line across the value axis.
     * area fills from the start of each mark's interval to its end, joined along the other axis.
     * arc draws one pie per cell of the table; rows and columns then take dimensions only.
     * boxplot summarises the records of each member along the one continuous axis.
     */
    mark: 'bar' | 'point' | 'circle' | 'tick' | 'line' | 'area' | 'rect' | 'text' | 'arc' | 'boxplot';
    /** A discrete field gives one color per member. A continuous field, aggregated or not, gives a continuous scale. */
    color?: string;
    /**
     * Dimensions that split marks without coloring them. For a box plot they only set the
     * grain of the records a box summarises; boxes are split by color alone.
     */
    detail?: string[];
    /** The measure that sizes the slices of arc marks. Without it every slice gets the same share. */
    angle?: string;
    /**
     * The value written by text marks; without it a text mark shows the measure it is positioned
     * by. On any other mark it is a label written next to the mark, or inside it where it fits.
     * Labels that would run into each other are left out.
     */
    text?: string;
    /**
     * Sizes marks by a field: the area of points, the thickness of bars, the length of ticks, the
     * width of lines, the font size of text, the side of heat map cells. Numbers size from
     * zero by default, dates from the start of their range and discrete members by rank.
     */
    size?: string;
    /** Makes marks more or less opaque by value on a continuous scale or by rank for discrete members. */
    opacity?: string;
    /** Gives each member of a dimension its own symbol. Only point and circle marks have one. */
    shape?: string;
    /** String order for inferred discrete channel domains. Axes and explicit palettes retain their own order. */
    categoryOrder?: 'natural' | 'lexical';
    /** `rows` and `columns` apply to every value axis on that shelf, time axes excepted. */
    scales?: { rows?: ScaleOptions; columns?: ScaleOptions; color?: ScaleOptions; size?: ScaleOptions; opacity?: ScaleOptions; shape?: Pick<ScaleOptions, 'independent'> };
    /**
     * How bars and areas that share a position pile up. They stack end to end unless this is
     * false, in which case they overlap from the zero line. 'normalize' stacks their shares of
     * the pile, so every pile runs from 0 to 100%. 'center' stacks them end to end with the
     * pile centered on zero. Both of those pile magnitudes, whatever the sign.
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
     */
    limit?: { rows: number; by?: string; direction?: 'ascending' | 'descending' };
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
/** 'raw' returns the listed fields of every source row, duplicates included. Raw numeric bars and unaggregated box plots need every observation. */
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
export interface Plan {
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
    /** Smallest distance between two positions on this axis, in domain units. Sizes bars drawn at continuous positions. */
    step?: number;
    /** Names the range this axis shows. Every leaf that shares the range has the same key; a zoom is stored under it. */
    key?: string;
    /** The range the data and the axis settings ask for. It differs from `domain` while the axis is zoomed or panned. */
    full?: [number, number];
    /** How values are spread along the axis. Linear when absent. */
    type?: import('./warp').ScaleType;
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
    id: string;
    index: number;
    branch: AxisBranch;
    path: PathPart[];
    /** Half-open leaf range. */
    start: number;
    end: number;
    offset: number;
    size: number;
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
     * For an arc, the slice as shares of a full turn. For a box, the whisker ends.
     */
    start: number;
    end: number;
    /** Sum of the raw Y values at this X position in this pane. */
    stackTotal?: number;
    /** Under a normalized stack: the mark's share of its pile, between 0 and 1. */
    share?: number;
    /** Set on the one mark that stands for a whole box. Its record holds the dimensions and the median. */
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
    axis: 'x' | 'y';
    /** Source field id and the label of this axis, including its aggregation. */
    field: string;
    label: string;
    /** How many mark values were omitted for this reason. */
    count: number;
} & (
    | { code: 'log-axis-omitted'; reason: 'zero' | 'negative' | 'positive' }
    | { code: 'axis-value-omitted'; reason: 'missing' | 'invalid-number' | 'invalid-date' }
);
export interface WorksheetModel {
    /** Data-dependent omissions, counted over the whole result before clipping and zoom. */
    warnings?: WorksheetWarning[];
    /** How numbers, dates and the sheet's own words are written. */
    format: import('./formats').Format;
    /** The spans of the fields on size and opacity, and the members of the field on shape. */
    channels: { size?: import('./channels').ChannelScale; opacity?: import('./channels').ChannelScale; shape?: import('./channels').ChannelScale };
    /** What the legend strip shows, top to bottom. */
    legends: import('./channels').LegendBlock[];
    legendHeight: number;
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
}
export const field = (instanceId: string): AxisExpr => ({ kind: 'field', instanceId });
export const nest = (...items: AxisExpr[]): AxisExpr => ({ kind: 'nest', items });
export const concat = (...items: AxisExpr[]): AxisExpr => ({ kind: 'concat', items });
export const groupsMarks = (field: FieldInstance) => !field.aggregate && (field.display === 'discrete' || field.dimension === true);
export const resultKey = (instance: FieldInstance) => instance.aggregate ? `__ws_${instance.id}` : instance.field;
