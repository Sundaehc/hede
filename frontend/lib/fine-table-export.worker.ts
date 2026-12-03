import { Workbook } from "exceljs"

function excelColumnWidth(value: string | number | null | undefined) {
  if (value == null) return 0
  return Array.from(String(value)).reduce(
    (width, character) => width + (character.charCodeAt(0) <= 0xff ? 1 : 2),
    0,
  )
}

self.onmessage = async (event: MessageEvent<(string | number | null | undefined)[][]>) => {
  try {
    const rows = event.data
    const workbook = new Workbook()
    workbook.creator = "赫德商品运营系统"
    workbook.created = new Date()
    const worksheet = workbook.addWorksheet("商品精细表", {
      views: [{ state: "frozen", xSplit: 2, ySplit: 1 }],
    })
    worksheet.properties.defaultRowHeight = 18
    worksheet.addRows(rows.map((row) => row.map((value) => value ?? "")))

    const header = worksheet.getRow(1)
    header.height = 26
    header.font = { bold: true, color: { argb: "FFFFFFFF" } }
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF334155" } }
    header.alignment = { horizontal: "center", vertical: "middle" }

    const columnCount = rows[0]?.length ?? 0
    const widthSample = rows.slice(0, 501)
    worksheet.columns = Array.from({ length: columnCount }, (_, columnIndex) => {
      const width = widthSample.reduce(
        (max, row) => Math.max(max, excelColumnWidth(row[columnIndex])),
        0,
      )
      return { width: Math.min(36, Math.max(10, width + 2)) }
    })
    if (columnCount > 0) {
      worksheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columnCount } }
    }
    worksheet.getColumn(1).numFmt = "@"
    worksheet.getColumn(2).numFmt = "@"

    const buffer = new Uint8Array(await workbook.xlsx.writeBuffer()).buffer
    self.postMessage({ buffer }, { transfer: [buffer] })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "生成 Excel 失败" })
  }
}
