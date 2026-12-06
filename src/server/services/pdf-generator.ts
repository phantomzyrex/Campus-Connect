import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface CertificatePdfData {
  institutionName: string;
  studentName: string;
  rollNo: string;
  eventTitle: string;
  eventDate: string;
  certificateNo: string;
  verifyUrl: string;
}

/**
 * Generates an official landscape PDF participation certificate with an embedded verification QR code.
 */
export async function generateCertificatePdf(data: CertificatePdfData): Promise<Buffer> {
  const qrBuffer = await QRCode.toBuffer(data.verifyUrl, {
    width: 140,
    margin: 1,
    color: { dark: '#0F172A', light: '#FFFFFF' },
  });

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 48,
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const w = doc.page.width;
    const h = doc.page.height;

    // Outer double border
    doc.rect(24, 24, w - 48, h - 48).lineWidth(2).stroke('#1D4ED8');
    doc.rect(32, 32, w - 64, h - 64).lineWidth(0.75).stroke('#94A3B8');

    // Institution Header
    doc
      .fillColor('#1D4ED8')
      .font('Helvetica-Bold')
      .fontSize(14)
      .text(data.institutionName.toUpperCase(), 0, 72, { align: 'center', characterSpacing: 2 });

    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(34)
      .text('Certificate of Participation', 0, 114, { align: 'center' });

    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(14)
      .text('This certifies that', 0, 178, { align: 'center' });

    // Recipient
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(28)
      .text(data.studentName, 0, 212, { align: 'center' });

    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(12)
      .text(`Roll Number: ${data.rollNo}`, 0, 250, { align: 'center' });

    // Event statement
    doc
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(14)
      .text('actively participated in and successfully checked in at', 0, 290, { align: 'center' });

    doc
      .fillColor('#1D4ED8')
      .font('Helvetica-Bold')
      .fontSize(20)
      .text(data.eventTitle, 72, 320, { align: 'center', width: w - 144 });

    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(13)
      .text(`Held on ${data.eventDate}`, 0, 368, { align: 'center' });

    // Signature block left
    doc.moveTo(92, h - 115).lineTo(272, h - 115).lineWidth(1).stroke('#94A3B8');
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text('Office of Student Affairs', 92, h - 105, { width: 180, align: 'center' });
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(9)
      .text('CampusConnect Verified Digital Issue', 92, h - 89, { width: 180, align: 'center' });

    // Certificate ID center
    doc
      .fillColor('#475569')
      .font('Courier')
      .fontSize(10)
      .text(`Certificate ID: ${data.certificateNo}`, 0, h - 105, { align: 'center' });
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8.5)
      .text(`Verify at: ${data.verifyUrl}`, 0, h - 88, { align: 'center' });

    // QR Code right
    doc.image(qrBuffer, w - 180, h - 168, { width: 100, height: 100 });
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8)
      .text('Scan to Verify', w - 180, h - 64, { width: 100, align: 'center' });

    doc.end();
  });
}

export interface AttendanceReportPdfData {
  institutionName: string;
  courseCode: string;
  courseName: string;
  sectionName: string;
  threshold: number;
  generatedAt: string;
  rows: Array<{
    rollNo: string;
    studentName: string;
    attended: number;
    total: number;
    percentage: number;
    status: string;
  }>;
}

/**
 * Generates an official PDF attendance sheet and defaulter summary for faculty/admin export.
 */
export async function generateAttendanceReportPdf(data: AttendanceReportPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 44 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fillColor('#1D4ED8').font('Helvetica-Bold').fontSize(11).text(data.institutionName.toUpperCase());
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text(`Attendance Report — ${data.courseCode}: ${data.courseName}`, { paragraphGap: 4 });
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(10)
      .text(
        `Section: ${data.sectionName}  |  Minimum Threshold: ${data.threshold}%  |  Generated: ${data.generatedAt}`,
        { paragraphGap: 16 }
      );

    // Header row
    const colX = [44, 130, 315, 385, 450, 505];
    const startY = doc.y;
    doc.rect(44, startY, 507, 22).fill('#F1F5F9');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5);
    doc.text('Roll No', colX[0] + 4, startY + 6);
    doc.text('Student Name', colX[1], startY + 6);
    doc.text('Attended', colX[2], startY + 6);
    doc.text('Total', colX[3], startY + 6);
    doc.text('Percent', colX[4], startY + 6);
    doc.text('Status', colX[5], startY + 6);

    let y = startY + 26;
    doc.font('Helvetica').fontSize(9.5);
    for (const row of data.rows) {
      if (y > 760) {
        doc.addPage();
        y = 48;
      }
      doc.fillColor('#0F172A').text(row.rollNo, colX[0] + 4, y);
      doc.text(row.studentName, colX[1], y, { width: 175 });
      doc.text(String(row.attended), colX[2], y);
      doc.text(String(row.total), colX[3], y);
      doc.text(`${row.percentage.toFixed(1)}%`, colX[4], y);
      doc
        .fillColor(row.status === 'SHORTAGE' ? '#DC2626' : row.status === 'WARNING' ? '#D97706' : '#16A34A')
        .text(row.status, colX[5], y);
      doc.moveTo(44, y + 16).lineTo(551, y + 16).lineWidth(0.5).stroke('#E2E8F0');
      y += 20;
    }

    doc.end();
  });
}
